#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <atomic>
#include <chrono>
#include <exception>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "BobaFrames.h"

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;
bool CameraInstalled();
int CameraCommand(const wchar_t* command);

// Only a 16-byte descriptor crosses the pipe. The pixels remain on the GPU
// until NV12 readback for the virtual camera's shared frame buffer.
struct FrameMessage {
    uint64_t handle;
    uint32_t sequence;
    uint32_t reserved;
};
static_assert(sizeof(FrameMessage) == 16);

class Handle {
public:
    HANDLE value = nullptr;
    explicit Handle(HANDLE handle = nullptr) : value(handle) {}
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};

static void Check(HRESULT result, const char* operation) {
    if (FAILED(result)) {
        char code[32];
        sprintf_s(code, " (0x%08lX)", static_cast<unsigned long>(result));
        throw std::runtime_error(std::string(operation) + code);
    }
}

static std::string Utf8(const wchar_t* value) {
    int length = WideCharToMultiByte(CP_UTF8, 0, value, -1, nullptr, 0, nullptr, nullptr);
    std::string output(length, '\0');
    WideCharToMultiByte(CP_UTF8, 0, value, -1, output.data(), length, nullptr, nullptr);
    output.resize(length - 1);
    return output;
}

// Scale NV12 before CPU readback. Use a private input texture because a
// Chromium-owned shared resource is not necessarily a video processor input.
class Nv12Scaler {
    ComPtr<ID3D11VideoContext> context;
    ComPtr<ID3D11VideoProcessor> processor;
    ComPtr<ID3D11Texture2D> input, output;
    ComPtr<ID3D11VideoProcessorInputView> inputView;
    ComPtr<ID3D11VideoProcessorOutputView> outputView;
    D3D11_BOX source;
public:
    Nv12Scaler(ID3D11Device* device, ID3D11DeviceContext* immediate, int w, int h, int dw, int dh)
        : source{0, 0, 0, UINT(w), UINT(h), 1} {
        ComPtr<ID3D11VideoDevice> video;
        Check(device->QueryInterface(IID_PPV_ARGS(&video)), "Missing video processor");
        Check(immediate->QueryInterface(IID_PPV_ARGS(&context)), "Missing video context");
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC desc{};
        desc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
        desc.InputWidth = w;
        desc.InputHeight = h;
        desc.OutputWidth = dw;
        desc.OutputHeight = dh;
        // No frame interpolation. The publisher owns the output cadence.
        desc.InputFrameRate = desc.OutputFrameRate = {60, 1};
        ComPtr<ID3D11VideoProcessorEnumerator> formats;
        Check(video->CreateVideoProcessorEnumerator(&desc, &formats), "Cannot enumerate video formats");
        Check(video->CreateVideoProcessor(formats.Get(), 0, &processor), "Cannot create video processor");
        D3D11_TEXTURE2D_DESC tex{};
        tex.Width = w;
        tex.Height = h;
        tex.MipLevels = tex.ArraySize = tex.SampleDesc.Count = 1;
        tex.Format = DXGI_FORMAT_NV12;
        Check(device->CreateTexture2D(&tex, nullptr, &input), "Cannot create scaling input");
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC in{};
        in.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
        Check(video->CreateVideoProcessorInputView(input.Get(), formats.Get(), &in, &inputView),
              "Cannot use NV12 scaling input");
        tex.Width = dw;
        tex.Height = dh;
        tex.BindFlags = D3D11_BIND_RENDER_TARGET;
        Check(device->CreateTexture2D(&tex, nullptr, &output), "Cannot create scaling output");
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC out{};
        out.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
        Check(video->CreateVideoProcessorOutputView(output.Get(), formats.Get(), &out, &outputView),
              "Cannot use NV12 scaling output");
        RECT from{0, 0, w, h}, to{0, 0, dw, dh};
        context->VideoProcessorSetStreamFrameFormat(processor.Get(), 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
        context->VideoProcessorSetStreamAutoProcessingMode(processor.Get(), 0, FALSE);
        context->VideoProcessorSetStreamSourceRect(processor.Get(), 0, TRUE, &from);
        context->VideoProcessorSetStreamDestRect(processor.Get(), 0, TRUE, &to);
        context->VideoProcessorSetOutputTargetRect(processor.Get(), TRUE, &to);
    }
    ID3D11Texture2D* Scale(ID3D11DeviceContext* immediate, ID3D11Texture2D* texture) {
        immediate->CopySubresourceRegion(input.Get(), 0, 0, 0, 0, texture, 0, &source);
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable = TRUE;
        stream.pInputSurface = inputView.Get();
        return SUCCEEDED(context->VideoProcessorBlt(processor.Get(), outputView.Get(), 0, 1, &stream))
            ? output.Get() : nullptr;
    }
};

// Older GPUs may accept NV12 input but only RGB output. In that case keep
// the original readback path and resize Y and interleaved UV independently.
static void CopyPlane(BYTE* dst, const BYTE* src, UINT pitch, int w, int h, int dw, int dh, int step) {
    for (int y = 0; y < dh; ++y) {
        auto in = src + size_t((2 * y + 1) * h / (2 * dh)) * pitch;
        if (w == dw) memcpy(dst, in, dw);
        else for (int x = 0; x < dw; x += step) {
            int column = ((2 * x + step) * w / (2 * dw)) & ~(step - 1);
            dst[x] = in[column];
            if (step == 2) dst[x + 1] = in[column + 1];
        }
        dst += dw;
    }
}

class GpuReader {
    Handle parent;
    ComPtr<ID3D11Device1> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11Texture2D> staging;
    UINT stagingWidth = 0, stagingHeight = 0;
    std::unique_ptr<Nv12Scaler> scaler;
    bool cpuScale = false;
    std::string adapterName;

    void CreateDevice(IDXGIAdapter* adapter) {
        ComPtr<ID3D11Device> base;
        D3D_FEATURE_LEVEL actual;
        const D3D_FEATURE_LEVEL levels[] = { D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0 };
        Check(D3D11CreateDevice(adapter, adapter ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE,
            nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, levels, 2, D3D11_SDK_VERSION,
            &base, &actual, &context), "Cannot initialize hardware Direct3D 11");
        Check(base.As(&device), "Direct3D 11.1 is required");
        ComPtr<IDXGIDevice> dxgiDevice;
        ComPtr<IDXGIAdapter> actualAdapter;
        Check(base.As(&dxgiDevice), "Cannot query GPU");
        Check(dxgiDevice->GetAdapter(&actualAdapter), "Cannot query GPU adapter");
        DXGI_ADAPTER_DESC desc{};
        Check(actualAdapter->GetDesc(&desc), "Cannot query GPU name");
        adapterName = Utf8(desc.Description);
        staging.Reset();
        scaler.reset();
        cpuScale = false;
    }

    ComPtr<ID3D11Texture2D> Open(HANDLE handle) {
        ComPtr<ID3D11Texture2D> texture;
        HRESULT result = device->OpenSharedResource1(handle, IID_PPV_ARGS(&texture));
        if (SUCCEEDED(result)) return texture;
        // The Chromium texture may belong to a different adapter on multi-GPU PCs.
        ComPtr<IDXGIFactory1> factory;
        Check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)), "Cannot enumerate GPUs");
        ComPtr<IDXGIAdapter1> adapter;
        for (UINT i = 0; factory->EnumAdapters1(i, &adapter) != DXGI_ERROR_NOT_FOUND; ++i, adapter.Reset()) {
            DXGI_ADAPTER_DESC1 desc{};
            adapter->GetDesc1(&desc);
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;
            try {
                CreateDevice(adapter.Get());
                result = device->OpenSharedResource1(handle, IID_PPV_ARGS(&texture));
                if (SUCCEEDED(result)) return texture;
            } catch (const std::exception&) {}
        }
        Check(result, "Cannot open Chromium GPU texture");
        return texture;
    }
public:
    explicit GpuReader(DWORD parentId) : parent(OpenProcess(PROCESS_DUP_HANDLE, FALSE, parentId)) {
        if (!parent.value) throw std::runtime_error("Cannot access the texture sender");
        CreateDevice(nullptr);
    }
    const std::string& Adapter() const { return adapterName; }
    void Read(const FrameMessage& message, std::vector<BYTE>& frame, int width, int height, int dw, int dh) {
        HANDLE duplicated = nullptr;
        if (!DuplicateHandle(parent.value, reinterpret_cast<HANDLE>(message.handle), GetCurrentProcess(),
            &duplicated, 0, FALSE, DUPLICATE_SAME_ACCESS))
            throw std::runtime_error("Cannot duplicate GPU texture handle");
        Handle handle(duplicated);
        auto texture = Open(handle.value);
        D3D11_TEXTURE2D_DESC desc{};
        texture->GetDesc(&desc);
        if (desc.Format != DXGI_FORMAT_NV12 || desc.Width < UINT(width) || desc.Height < UINT(height))
            throw std::runtime_error("GPU capture did not provide a full NV12 frame");
        if (!scaler && !cpuScale && (width != dw || height != dh)) {
            try {
                scaler = std::make_unique<Nv12Scaler>(device.Get(), context.Get(), width, height, dw, dh);
            } catch (const std::runtime_error&) {
                cpuScale = true;
            }
        }
        ComPtr<IDXGIKeyedMutex> mutex;
        Check(texture.As(&mutex), "NV12 texture is missing synchronization");
        HRESULT acquired = mutex->AcquireSync(0, 1000);
        if (acquired != S_OK) throw std::runtime_error("GPU texture synchronization timed out");
        ID3D11Texture2D* readback = texture.Get();
        if (scaler) {
            if (auto scaled = scaler->Scale(context.Get(), texture.Get())) {
                readback = scaled;
                readback->GetDesc(&desc);
                width = dw;
                height = dh;
            } else {
                scaler.reset();
                cpuScale = true;
            }
        }
        if (!staging || stagingWidth != desc.Width || stagingHeight != desc.Height) {
            D3D11_TEXTURE2D_DESC copy = desc;
            copy.Usage = D3D11_USAGE_STAGING;
            copy.BindFlags = 0;
            copy.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            copy.MiscFlags = 0;
            HRESULT created = device->CreateTexture2D(&copy, nullptr, &staging);
            if (FAILED(created)) {
                mutex->ReleaseSync(0);
                Check(created, "Cannot allocate NV12 readback texture");
            }
            stagingWidth = desc.Width;
            stagingHeight = desc.Height;
        }
        context->CopyResource(staging.Get(), readback);
        D3D11_MAPPED_SUBRESOURCE mapped{};
        HRESULT result = context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped);
        // Map waits for the GPU copy to complete. Chromium can now reuse its texture.
        HRESULT released = mutex->ReleaseSync(0);
        Check(result, "GPU NV12 readback failed");
        const BYTE* source = static_cast<const BYTE*>(mapped.pData);
        CopyPlane(frame.data(), source, mapped.RowPitch, width, height, dw, dh, 1);
        source += size_t(desc.Height) * mapped.RowPitch;
        CopyPlane(frame.data() + size_t(dw) * dh, source, mapped.RowPitch, width, height / 2, dw, dh / 2, 2);
        context->Unmap(staging.Get(), 0);
        Check(released, "Cannot release GPU texture synchronization");
    }
};

static void Run(int width, int height, DWORD parentId, const wchar_t* queueName, int edge, int fps) {
    const int longEdge = edge * 16 / 9;
    const int dw = width > height ? longEdge : edge;
    const int dh = width > height ? edge : longEdge;
    boba::FrameWriter queue(dw, dh, queueName, fps);
    GpuReader gpu(parentId);
    std::vector<BYTE> frame(boba::PayloadBytes(dw, dh));
    std::atomic<bool> ended{ false };
    // Only the reader waits for D3D. The publisher never reads a buffer being filled.
    std::vector<BYTE> back(frame.size());
    std::mutex frameLock, outputLock;
    bool ready = false, fresh = false;
    std::exception_ptr failure;
    Handle changed(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    if (!changed.value) throw std::runtime_error("Cannot create frame signal");
    std::cout << "READY" << std::endl;
    std::thread reader([&]() {
        try {
            bool first = true;
            while (!ended) {
                FrameMessage message{};
                DWORD total = 0;
                while (total < sizeof(message)) {
                    DWORD count = 0;
                    if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), reinterpret_cast<BYTE*>(&message) + total,
                        sizeof(message) - total, &count, nullptr) || !count) {
                        ended = true;
                        SetEvent(changed.value);
                        return;
                    }
                    total += count;
                }
                auto begin = Clock::now();
                gpu.Read(message, back, width, height, dw, dh);
                double elapsed = std::chrono::duration<double, std::milli>(Clock::now() - begin).count();
                {
                    std::lock_guard<std::mutex> output(outputLock);
                    std::cout << "FRAME " << message.sequence << " " << elapsed << std::endl;
                    if (first) std::cout << "GPU " << gpu.Adapter() << std::endl;
                }
                {
                    std::lock_guard<std::mutex> guard(frameLock);
                    frame.swap(back);
                    ready = fresh = true;
                }
                if (first) SetEvent(changed.value);
                first = false;
            }
        } catch (...) {
            failure = std::current_exception();
            ended = true;
            SetEvent(changed.value);
        }
    });
    const auto interval = std::chrono::nanoseconds(1000000000 / (fps ? fps : boba::FrameRate));
    auto next = Clock::now(), report = next;
    uint64_t published = 0, updated = 0;
    try {
        while (!ended) {
            auto now = Clock::now();
            if (now >= next) {
                {
                    std::lock_guard<std::mutex> guard(frameLock);
                    if (ready) {
                        queue.Publish(frame.data());
                        ++published;
                        if (fresh) ++updated;
                        fresh = false;
                    }
                }
                if (published == 1) {
                    std::lock_guard<std::mutex> output(outputLock);
                    std::cout << "STREAMING" << std::endl;
                }
                if (published && now >= report) {
                    std::lock_guard<std::mutex> output(outputLock);
                    std::cout << "STATS " << published << " " << updated << std::endl;
                    report = now + std::chrono::milliseconds(250);
                }
                next += interval;
                if (next <= now) next = now + interval;
            }
            auto wait = std::chrono::duration_cast<std::chrono::milliseconds>(next - Clock::now()).count();
            WaitForSingleObject(changed.value, static_cast<DWORD>(wait > 0 ? wait : 1));
        }
    } catch (...) {
        ended = true;
        CancelSynchronousIo(reader.native_handle());
        reader.join();
        throw;
    }
    reader.join();
    if (failure) std::rethrow_exception(failure);
}

int wmain(int argc, wchar_t** argv) {
    SetConsoleOutputCP(CP_UTF8);
    try {
        if (argc == 2 && std::wstring(argv[1]) == L"--check") {
            std::cout << "{\"installed\":" << (CameraInstalled() ? "true" : "false") << "}" << std::endl;
            return 0;
        }
        if (argc == 2 && (!std::wcscmp(argv[1], L"--install") || !std::wcscmp(argv[1], L"--uninstall") ||
                          !std::wcscmp(argv[1], L"--check-test")))
            return CameraCommand(argv[1]);
        int edge = 1440, fps = 0;
        if (argc == 8 || argc == 9) {
            if (std::wcscmp(argv[argc - 3], L"--output"))
                throw std::runtime_error("Invalid GPU camera output");
            const std::wstring size(argv[argc - 2]), rate(argv[argc - 1]);
            if ((size != L"720" && size != L"1080" && size != L"1440") ||
                (rate != L"30" && rate != L"60"))
                throw std::runtime_error("Invalid GPU output resolution or frame rate");
            edge = std::stoi(size);
            fps = std::stoi(rate);
            argc -= 3;
        }
        if (argc != 5 && argc != 6) throw std::runtime_error("Invalid GPU camera arguments");
        int width = std::stoi(argv[2]), height = std::stoi(argv[3]);
        DWORD parent = static_cast<DWORD>(std::stoul(argv[4]));
        if (std::wstring(argv[1]) != L"--gpu" || !parent || !boba::NativeSize(width, height))
            throw std::runtime_error("Invalid GPU camera size");
        if (argc == 6 && std::wstring(argv[5]).rfind(L"Vomate.Camera.Test.", 0) != 0)
            throw std::runtime_error("Invalid test queue name");
        if (argc == 5 && !CameraInstalled())
            throw std::runtime_error("Boba Virtual Camera is not installed");
        Run(width, height, parent, argc == 6 ? argv[5] : boba::QueueName, edge, fps);
        return 0;
    } catch (const std::exception& error) { std::cerr << error.what() << std::endl; return 1; }
}
