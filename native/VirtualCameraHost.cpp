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
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;
constexpr int FrameRate = 60;
constexpr int QueueMarker = 0x564f4d41;
constexpr wchar_t CameraClass[] = L"CLSID\\{A3FCE0F5-3493-419F-958A-ABA1250EC20B}\\InprocServer32";

// Only a 16-byte descriptor crosses the pipe. The pixels remain on the GPU
// until the NV12 readback required by the OBS DirectShow shared-memory queue.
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

static bool Installed() {
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CLASSES_ROOT, CameraClass, 0, KEY_READ | KEY_WOW64_64KEY, &key) != ERROR_SUCCESS)
        return false;
    wchar_t file[32768];
    DWORD size = sizeof(file), type = 0;
    LONG result = RegQueryValueExW(key, nullptr, nullptr, &type, reinterpret_cast<BYTE*>(file), &size);
    RegCloseKey(key);
    return result == ERROR_SUCCESS && type == REG_SZ && GetFileAttributesW(file) != INVALID_FILE_ATTRIBUTES;
}

class VideoQueue {
    Handle mapping;
    BYTE* memory = nullptr;
    uint32_t offsets[3]{};
    uint32_t sequence = 0;
    size_t frameBytes;
public:
    VideoQueue(int width, int height, const wchar_t* name, DWORD parentId) : frameBytes(size_t(width) * height * 3 / 2) {
        uint32_t capacity = 96;
        for (int i = 0; i < 3; ++i) {
            offsets[i] = capacity;
            capacity = (capacity + 32 + static_cast<uint32_t>(frameBytes) + 31) & ~31u;
        }
        mapping.value = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, capacity, name);
        DWORD creationError = GetLastError();
        if (!mapping.value) throw std::runtime_error("Cannot create virtual camera queue");
        memory = static_cast<BYTE*>(MapViewOfFile(mapping.value, FILE_MAP_ALL_ACCESS, 0, 0, capacity));
        if (!memory) throw std::runtime_error("Cannot map virtual camera queue");
        // A forced GPU restart skips the destructor. A consumer may keep this mapping alive.
        // We already hold the writer mutex. Reuse only this parent's verified, exited helper.
        bool resume = false;
        if (creationError == ERROR_ALREADY_EXISTS && Read<int32_t>(48) == QueueMarker) {
            wchar_t previous[16]{};
            DWORD length = GetEnvironmentVariableW(L"VOMATE_CAMERA_PREVIOUS_PID", previous, 16);
            DWORD pid = length && length < 16 ? std::wcstoul(previous, nullptr, 10) : 0;
            if (pid && Read<DWORD>(52) == parentId && Read<DWORD>(56) == pid &&
                Read<int>(28) == width && Read<int>(32) == height) {
                Handle prior(OpenProcess(SYNCHRONIZE, FALSE, pid));
                resume = prior.value ? WaitForSingleObject(prior.value, 0) == WAIT_OBJECT_0
                                     : GetLastError() == ERROR_INVALID_PARAMETER;
            }
        }
        if (creationError == ERROR_ALREADY_EXISTS && !resume &&
            (Read<int32_t>(8) != 3 || Read<int32_t>(48) != QueueMarker)) {
            UnmapViewOfFile(memory);
            memory = nullptr;
            throw std::runtime_error("OBS Virtual Camera is already in use; stop the other output first");
        }
        if (resume) {
            sequence = Read<uint32_t>(4);
            Write<DWORD>(56, GetCurrentProcessId());
            return;
        }
        memset(memory, 0, 80);
        Write<DWORD>(52, parentId);
        Write<DWORD>(56, GetCurrentProcessId());
        Write<int32_t>(48, QueueMarker);
        Write<int32_t>(8, 1);
        for (int i = 0; i < 3; ++i) Write<uint32_t>(12 + i * 4, offsets[i]);
        Write<int32_t>(28, width);
        Write<int32_t>(32, height);
        // OBS queue interval is in DirectShow's 100-nanosecond units.
        Write<int64_t>(40, 10000000LL / FrameRate);
    }
    ~VideoQueue() {
        if (memory) { Write<int32_t>(8, 3); UnmapViewOfFile(memory); }
    }
    template<class T> T Read(size_t offset) const { T value; memcpy(&value, memory + offset, sizeof(T)); return value; }
    template<class T> void Write(size_t offset, T value) { memcpy(memory + offset, &value, sizeof(T)); }
    void Publish(const std::vector<BYTE>& frame) {
        uint32_t index = ++sequence;
        uint32_t offset = offsets[index % 3];
        Write<uint32_t>(0, index);
        LARGE_INTEGER ticks, frequency;
        QueryPerformanceCounter(&ticks);
        QueryPerformanceFrequency(&frequency);
        Write<int64_t>(offset, static_cast<int64_t>(ticks.QuadPart * (1000000000.0 / frequency.QuadPart)));
        memcpy(memory + offset + 32, frame.data(), frameBytes);
        MemoryBarrier();
        Write<uint32_t>(4, index);
        Write<int32_t>(8, 2);
    }
};

class GpuReader {
    Handle parent;
    ComPtr<ID3D11Device1> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11Texture2D> staging;
    UINT stagingWidth = 0, stagingHeight = 0;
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
    void Read(const FrameMessage& message, std::vector<BYTE>& frame, int width, int height) {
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
        if (!staging || stagingWidth != desc.Width || stagingHeight != desc.Height) {
            D3D11_TEXTURE2D_DESC copy = desc;
            copy.Usage = D3D11_USAGE_STAGING;
            copy.BindFlags = 0;
            copy.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            copy.MiscFlags = 0;
            Check(device->CreateTexture2D(&copy, nullptr, &staging), "Cannot allocate NV12 readback texture");
            stagingWidth = desc.Width;
            stagingHeight = desc.Height;
        }
        ComPtr<IDXGIKeyedMutex> mutex;
        Check(texture.As(&mutex), "NV12 texture is missing synchronization");
        HRESULT acquired = mutex->AcquireSync(0, 1000);
        if (acquired != S_OK) throw std::runtime_error("GPU texture synchronization timed out");
        context->CopyResource(staging.Get(), texture.Get());
        D3D11_MAPPED_SUBRESOURCE mapped{};
        HRESULT result = context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped);
        // Map waits for the GPU copy to complete. Chromium can now reuse its texture.
        HRESULT released = mutex->ReleaseSync(0);
        Check(result, "GPU NV12 readback failed");
        const BYTE* source = static_cast<const BYTE*>(mapped.pData);
        for (int y = 0; y < height; ++y)
            memcpy(frame.data() + size_t(y) * width, source + size_t(y) * mapped.RowPitch, width);
        source += size_t(desc.Height) * mapped.RowPitch;
        for (int y = 0; y < height / 2; ++y)
            memcpy(frame.data() + size_t(width) * height + size_t(y) * width,
                source + size_t(y) * mapped.RowPitch, width);
        context->Unmap(staging.Get(), 0);
        Check(released, "Cannot release GPU texture synchronization");
    }
};

static void SaveLastFormat(int width, int height) {
    wchar_t directory[32768];
    if (!GetEnvironmentVariableW(L"APPDATA", directory, 32768)) return;
    std::wstring file = std::wstring(directory) + L"\\obs-virtualcam.txt";
    std::wstring temporary = file + L".vomate-" + std::to_wstring(GetCurrentProcessId()) + L".tmp";
    std::string text = std::to_string(width) + "x" + std::to_string(height) + "x" + std::to_string(10000000 / FrameRate);
    {
        Handle output(CreateFileW(temporary.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
        if (output.value == INVALID_HANDLE_VALUE) return;
        DWORD written;
        WriteFile(output.value, text.data(), static_cast<DWORD>(text.size()), &written, nullptr);
    }
    MoveFileExW(temporary.c_str(), file.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    DeleteFileW(temporary.c_str());
}

static void Run(int width, int height, DWORD parentId, const wchar_t* queueName) {
    const bool production = std::wstring(queueName) == L"OBSVirtualCamVideo";
    const std::wstring mutexName = production ? L"Vomate.OBS.VirtualCamera.Writer" : std::wstring(queueName) + L".Writer";
    Handle ownership(CreateMutexW(nullptr, FALSE, mutexName.c_str()));
    DWORD acquired = WaitForSingleObject(ownership.value, 0);
    if (acquired != WAIT_OBJECT_0 && acquired != WAIT_ABANDONED)
        throw std::runtime_error("OBS Virtual Camera is already in use; stop the other output first");
    try {
        VideoQueue queue(width, height, queueName, parentId);
        GpuReader gpu(parentId);
        std::vector<BYTE> frame(size_t(width) * height * 3 / 2);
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
                    gpu.Read(message, back, width, height);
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
        const auto interval = std::chrono::nanoseconds(1000000000 / FrameRate);
        auto next = Clock::now(), report = next;
        uint64_t published = 0, updated = 0;
        try {
            while (!ended) {
                auto now = Clock::now();
                if (now >= next) {
                    {
                        std::lock_guard<std::mutex> guard(frameLock);
                        if (ready) {
                            queue.Publish(frame);
                            ++published;
                            if (fresh) ++updated;
                            fresh = false;
                        }
                    }
                    if (published == 1) {
                        if (production) SaveLastFormat(width, height);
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
    } catch (...) { ReleaseMutex(ownership.value); throw; }
    ReleaseMutex(ownership.value);
}

int wmain(int argc, wchar_t** argv) {
    SetConsoleOutputCP(CP_UTF8);
    try {
        if (argc == 2 && std::wstring(argv[1]) == L"--check") {
            std::cout << "{\"installed\":" << (Installed() ? "true" : "false") << "}" << std::endl;
            return 0;
        }
        if (!Installed()) throw std::runtime_error("Install the OBS Virtual Camera driver first");
        if (argc != 5 && argc != 6) throw std::runtime_error("Invalid GPU camera arguments");
        int width = std::stoi(argv[2]), height = std::stoi(argv[3]);
        DWORD parent = static_cast<DWORD>(std::stoul(argv[4]));
        if (std::wstring(argv[1]) != L"--gpu" || !parent ||
            !((width == 2560 && height == 1440) || (width == 1440 && height == 2560)))
            throw std::runtime_error("Invalid GPU camera size");
        if (argc == 6 && std::wstring(argv[5]).rfind(L"Vomate.Camera.Test.", 0) != 0)
            throw std::runtime_error("Invalid test queue name");
        Run(width, height, parent, argc == 6 ? argv[5] : L"OBSVirtualCamVideo");
        return 0;
    } catch (const std::exception& error) { std::cerr << error.what() << std::endl; return 1; }
}
