// x64: DirectShowProbe.exe [absolute path to the unregistered camera DLL]
// Uses the production channel. FrameWriter refuses to displace an active sender.
#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <dshow.h>
#include <wrl/client.h>
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <vector>
#include "../../native/BobaCamera.h"
#include "../../native/BobaFrames.h"

#pragma comment(lib, "strmiids.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "uuid.lib")

using Microsoft::WRL::ComPtr;

namespace {
// The Windows Sample Grabber and Null Renderer are available via COM. Modern
// SDKs no longer include qedit.h, so declare only the interfaces in use.
constexpr CLSID GrabberId = {0xc1f400a0, 0x3f08, 0x11d3, {0x9f, 0x0b, 0, 0x60, 8, 3, 0x9e, 0x37}};
constexpr CLSID RendererId = {0xc1f400a4, 0x3f08, 0x11d3, {0x9f, 0x0b, 0, 0x60, 8, 3, 0x9e, 0x37}};

struct __declspec(uuid("0579154A-2B53-4994-B0D0-E773148EFF85")) GrabberCallback : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE SampleCB(double, IMediaSample*) = 0;
    virtual HRESULT STDMETHODCALLTYPE BufferCB(double, BYTE*, long) = 0;
};
struct __declspec(uuid("6B652FFF-11FE-4FCE-92AD-0266B5D7C78F")) Grabber : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE SetOneShot(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetMediaType(const AM_MEDIA_TYPE*) = 0;
    virtual HRESULT STDMETHODCALLTYPE GetConnectedMediaType(AM_MEDIA_TYPE*) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetBufferSamples(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE GetCurrentBuffer(long*, long*) = 0;
    virtual HRESULT STDMETHODCALLTYPE GetCurrentSample(IMediaSample**) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetCallback(GrabberCallback*, long) = 0;
};

void Check(HRESULT hr, const char* operation) {
    if (FAILED(hr)) {
        std::fprintf(stderr, "%s HRESULT 0x%08lx\n", operation, static_cast<unsigned long>(hr));
        throw std::runtime_error(operation);
    }
}

ComPtr<IBaseFilter> OpenCamera(HMODULE dll) {
    ComPtr<IBaseFilter> source;
    if (dll) {
        using GetFactory = HRESULT(STDAPICALLTYPE*)(REFCLSID, REFIID, void**);
        auto entry = reinterpret_cast<GetFactory>(GetProcAddress(dll, "DllGetClassObject"));
        if (!entry) throw std::runtime_error("Missing DllGetClassObject");
        ComPtr<IClassFactory> factory;
        Check(entry(BobaCameraId, IID_PPV_ARGS(&factory)), "Get camera class factory");
        Check(factory->CreateInstance(nullptr, IID_PPV_ARGS(&source)), "Activate camera directly");
    } else {
        ComPtr<ICreateDevEnum> system;
        Check(CoCreateInstance(CLSID_SystemDeviceEnum, nullptr, CLSCTX_INPROC_SERVER,
            IID_PPV_ARGS(&system)), "Create device enumerator");
        ComPtr<IEnumMoniker> devices;
        Check(system->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &devices, 0),
            "Enumerate video inputs");
        ComPtr<IMoniker> moniker;
        while (devices && devices->Next(1, &moniker, nullptr) == S_OK) {
            ComPtr<IPropertyBag> bag;
            if (FAILED(moniker->BindToStorage(nullptr, nullptr, IID_PPV_ARGS(&bag)))) continue;
            VARIANT name;
            VariantInit(&name);
            bool matches = SUCCEEDED(bag->Read(L"FriendlyName", &name, nullptr)) &&
                name.vt == VT_BSTR && name.bstrVal && wcscmp(name.bstrVal, BobaCameraName) == 0;
            VariantClear(&name);
            if (!matches) continue;
            Check(moniker->BindToObject(nullptr, nullptr, IID_PPV_ARGS(&source)), "Activate camera");
            break;
        }
        if (!source) throw std::runtime_error("Boba camera missing from DirectShow video inputs");
    }
    CLSID clsid{};
    Check(source->GetClassID(&clsid), "Camera class");
    if (clsid != BobaCameraId) throw std::runtime_error("Unexpected camera class");
    return source;
}

ComPtr<IPin> Pin(IBaseFilter* filter, PIN_DIRECTION wanted) {
    ComPtr<IEnumPins> pins;
    Check(filter->EnumPins(&pins), "Enumerate pins");
    ComPtr<IPin> pin;
    while (pins->Next(1, &pin, nullptr) == S_OK) {
        PIN_DIRECTION direction{};
        Check(pin->QueryDirection(&direction), "Pin direction");
        if (direction == wanted) return pin;
    }
    throw std::runtime_error("Missing pin");
}

constexpr unsigned Color(unsigned y, unsigned u, unsigned v) { return y << 16 | u << 8 | v; }
constexpr unsigned Blue = Color(41, 240, 110), Red = Color(82, 90, 240), Black = Color(16, 128, 128);
constexpr GUID I420 = {0x30323449, 0, 0x0010, {0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71}};

struct Mode {
    int width, height, fps;
    GUID subtype;
    bool matches(const AM_MEDIA_TYPE& mt) const {
        auto info = reinterpret_cast<const VIDEOINFOHEADER*>(mt.pbFormat);
        return mt.majortype == MEDIATYPE_Video && mt.subtype == subtype &&
            mt.formattype == FORMAT_VideoInfo && info && mt.cbFormat >= sizeof(*info) &&
            info->bmiHeader.biWidth == width && info->bmiHeader.biHeight == height &&
            info->bmiHeader.biCompression == subtype.Data1 &&
            info->AvgTimePerFrame == 10000000 / fps && info->dwBitRate > 0;
    }
};

void Configure(IPin* pin, const Mode& mode) {
    ComPtr<IAMStreamConfig> config;
    Check(pin->QueryInterface(IID_PPV_ARGS(&config)), "Query IAMStreamConfig");
    int count = 0, size = 0;
    Check(config->GetNumberOfCapabilities(&count, &size), "Query capability count");
    if (count <= 0 || size != sizeof(VIDEO_STREAM_CONFIG_CAPS))
        throw std::runtime_error("Invalid capture capability list");
    bool found = false;
    for (int i = 0; i < count; ++i) {
        VIDEO_STREAM_CONFIG_CAPS caps{};
        AM_MEDIA_TYPE* mt = nullptr;
        Check(config->GetStreamCaps(i, &mt, reinterpret_cast<BYTE*>(&caps)), "Get stream caps");
        if (!mt) throw std::runtime_error("Missing capture format");
        bool valid = caps.MinBitsPerSecond > 0 && caps.MaxBitsPerSecond >= caps.MinBitsPerSecond &&
            caps.MinFrameInterval > 0 && caps.MaxFrameInterval >= caps.MinFrameInterval;
        HRESULT hr = S_OK;
        if (mode.matches(*mt)) {
            found = true;
            hr = config->SetFormat(mt);
        }
        CoTaskMemFree(mt->pbFormat);
        if (mt->pUnk) mt->pUnk->Release();
        CoTaskMemFree(mt);
        if (!valid) throw std::runtime_error("Invalid frame interval or bitrate in camera capabilities");
        Check(hr, "Select scaled capture format");
    }
    if (!found) throw std::runtime_error("Requested scaled format missing from camera capabilities");
}

void CheckPinned(IPin* pin, const Mode& mode) {
    ComPtr<IAMStreamConfig> config;
    Check(pin->QueryInterface(IID_PPV_ARGS(&config)), "Query fixed camera format");
    int count = 0, size = 0;
    Check(config->GetNumberOfCapabilities(&count, &size), "Query fixed capabilities");
    if (count != 2 || size != sizeof(VIDEO_STREAM_CONFIG_CAPS))
        throw std::runtime_error("Expected only the selected NV12 and I420 formats");
    AM_MEDIA_TYPE* mt = nullptr;
    Check(config->GetFormat(&mt), "Get fixed default");
    auto info = reinterpret_cast<VIDEOINFOHEADER*>(mt->pbFormat);
    bool valid = mode.matches(*mt);
    if (valid) {
        auto interval = info->AvgTimePerFrame;
        info->AvgTimePerFrame = 10000000 / (mode.fps == 30 ? 60 : 30);
        valid = pin->QueryAccept(mt) == S_FALSE && FAILED(config->SetFormat(mt));
        info->AvgTimePerFrame = interval;
        info->bmiHeader.biWidth = mode.width == 1920 ? 1280 : 1920;
        info->bmiHeader.biHeight = info->bmiHeader.biWidth == 1920 ? 1080 : 720;
        valid = valid && pin->QueryAccept(mt) == S_FALSE && FAILED(config->SetFormat(mt));
    }
    CoTaskMemFree(mt->pbFormat);
    if (mt->pUnk) mt->pUnk->Release();
    CoTaskMemFree(mt);
    if (!valid) throw std::runtime_error("Wrong default camera format or accepted an incompatible mode");
    Configure(pin, { mode.width, mode.height, mode.fps, I420 });
    Check(config->SetFormat(nullptr), "Reset fixed default");
}

class Samples final : public GrabberCallback {
    std::atomic<ULONG> refs{1};
    const int pixels;
    const bool planar;
    std::atomic<bool> malformed{false};
    std::atomic<unsigned> expected{0}, streak{0}, last{0};
public:
    explicit Samples(const Mode& mode) : pixels(mode.width * mode.height), planar(mode.subtype == I420) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid != IID_IUnknown && iid != __uuidof(GrabberCallback)) return E_NOINTERFACE;
        *out = static_cast<GrabberCallback*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs; }
    ULONG STDMETHODCALLTYPE Release() override {
        auto left = --refs;
        if (!left) delete this;
        return left;
    }
    HRESULT STDMETHODCALLTYPE SampleCB(double, IMediaSample*) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE BufferCB(double, BYTE* data, long length) override {
        if (!data || length != pixels * 3 / 2) {
            malformed = true;
            return S_OK;
        }
        const int vPlane = pixels + pixels / 4;
        unsigned first = Color(data[0], data[pixels], data[planar ? vPlane : pixels + 1]);
        unsigned end = Color(data[pixels - 1], data[planar ? vPlane - 1 : length - 2], data[length - 1]);
        last = first;
        if (first != end) malformed = true;
        if (first == expected) ++streak;
        else streak = 0;
        return S_OK;
    }
    void Await(unsigned color, boba::FrameWriter* writer = nullptr, int sourcePixels = 2560 * 1440) {
        // Transport is always native NV12, including when the receiver requests I420.
        std::vector<BYTE> frame(size_t(sourcePixels) * 3 / 2, static_cast<BYTE>(color >> 16));
        for (int i = sourcePixels; i < int(frame.size()); i += 2) {
            frame[i] = static_cast<BYTE>(color >> 8);
            frame[i + 1] = static_cast<BYTE>(color);
        }
        expected = color;
        streak = 0;
        ULONGLONG deadline = GetTickCount64() + 3000;
        while (GetTickCount64() < deadline) {
            if (malformed) throw std::runtime_error("Malformed or torn camera sample");
            if (streak >= 3) return;
            if (writer) writer->Publish(frame.data());
            Sleep(16);
        }
        std::fprintf(stderr, "Expected YUV %06x, got %06x\n", color, last.load());
        throw std::runtime_error("Timed out waiting for consecutive camera samples");
    }
};

void Exercise(HMODULE dll, const Mode& mode, bool fixed = false) {
    const bool portrait = mode.height > mode.width;
    const int width = fixed ? mode.width : portrait ? 1440 : 2560;
    const int height = fixed ? mode.height : portrait ? 2560 : 1440;
    auto writer = std::make_unique<boba::FrameWriter>(width, height, boba::QueueName, fixed ? mode.fps : 0);
    std::vector<BYTE> initial(boba::PayloadBytes(width, height), 128);
    std::fill_n(initial.begin(), width * height, 16);
    writer->Publish(initial.data());
    ComPtr<Samples> samples;
    samples.Attach(new Samples(mode));
    auto source = OpenCamera(dll);
    ComPtr<IGraphBuilder> graph;
    ComPtr<IBaseFilter> grabber, renderer;
    ComPtr<Grabber> capture;
    Check(CoCreateInstance(CLSID_FilterGraph, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&graph)), "Create graph");
    Check(CoCreateInstance(GrabberId, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&grabber)), "Create Sample Grabber");
    Check(CoCreateInstance(RendererId, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&renderer)), "Create Null Renderer");
    Check(grabber.As(&capture), "Query Sample Grabber");
    AM_MEDIA_TYPE request{};
    request.majortype = MEDIATYPE_Video;
    request.subtype = mode.subtype;
    request.formattype = FORMAT_VideoInfo;
    Check(capture->SetMediaType(&request), "Request capture subtype");
    Check(capture->SetCallback(samples.Get(), 1), "Set buffer callback");
    Check(graph->AddFilter(source.Get(), L"Boba"), "Add camera");
    Check(graph->AddFilter(grabber.Get(), L"Capture"), "Add grabber");
    Check(graph->AddFilter(renderer.Get(), L"Sink"), "Add renderer");
    writer->Publish(initial.data());
    auto output = Pin(source.Get(), PINDIR_OUTPUT);
    // Keep the two native cases on the default format negotiation path.
    if (fixed) CheckPinned(output.Get(), mode);
    else if (mode.width != width || mode.height != height) Configure(output.Get(), mode);
    Check(graph->ConnectDirect(output.Get(),
        Pin(grabber.Get(), PINDIR_INPUT).Get(), nullptr), "Connect camera");
    Check(graph->ConnectDirect(Pin(grabber.Get(), PINDIR_OUTPUT).Get(),
        Pin(renderer.Get(), PINDIR_INPUT).Get(), nullptr), "Connect renderer");
    AM_MEDIA_TYPE negotiated{};
    Check(capture->GetConnectedMediaType(&negotiated), "Get connected type");
    bool correct = mode.matches(negotiated);
    CoTaskMemFree(negotiated.pbFormat);
    if (negotiated.pUnk) negotiated.pUnk->Release();
    if (!correct) throw std::runtime_error("Wrong negotiated format, frame rate or orientation");
    ComPtr<IMediaControl> control;
    Check(graph.As(&control), "Get media control");
    try {
        Check(control->Run(), "Start graph");
        samples->Await(Blue, writer.get(), width * height);
        Check(control->Pause(), "Pause graph");
        Check(control->Run(), "Resume graph");
        samples->Await(Red, writer.get(), width * height);
        writer.reset();
        samples->Await(Black);
        Check(control->Stop(), "Stop graph");
        // A sender restart may change resolution. An existing DirectShow
        // graph still owns buffers sized for the previous configuration.
        int newHeight = fixed && mode.height != 720 ? 720 : 1440;
        int newWidth = newHeight * 16 / 9;
        if (portrait) std::swap(newWidth, newHeight);
        writer = std::make_unique<boba::FrameWriter>(newWidth, newHeight);
        Check(control->Run(), "Restart graph");
        samples->Await(Blue, writer.get(), newWidth * newHeight);
        Check(control->Stop(), "Stop restarted graph");
    } catch (...) {
        control->Stop();
        throw;
    }
    Check(capture->SetCallback(nullptr, 1), "Clear callback");
    std::printf("PASS %s %dx%d %s %d fps, blue -> red -> offline black -> restart blue\n",
        fixed ? "fixed" : "legacy", mode.width, mode.height, mode.subtype == I420 ? "I420" : "NV12", mode.fps);
}

void CALLBACK Watchdog(void*, BOOLEAN) {
    std::fputs("DirectShow graph timeout\n", stderr);
    TerminateProcess(GetCurrentProcess(), 124);
}
} // namespace

int wmain(int argc, wchar_t** argv) {
    HANDLE timer{};
    if (!CreateTimerQueueTimer(&timer, nullptr, Watchdog, nullptr, 35000, 0, WT_EXECUTEONLYONCE)) return 2;
    int status = 0;
    HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    HMODULE dll = nullptr;
    try {
        Check(com, "CoInitializeEx");
        if (argc == 2 && std::filesystem::path(argv[1]).is_absolute()) {
            dll = LoadLibraryExW(argv[1], nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
            if (!dll) Check(HRESULT_FROM_WIN32(GetLastError()), "Load camera DLL");
        } else if (argc != 1) throw std::runtime_error("Expected no arguments or an absolute DLL path");
        Exercise(dll, {2560, 1440, 60, MEDIASUBTYPE_NV12});
        Exercise(dll, {1440, 2560, 60, MEDIASUBTYPE_NV12});
        Exercise(dll, {1920, 1080, 30, MEDIASUBTYPE_NV12});
        Exercise(dll, {720, 1280, 30, I420});
        for (int edge : {720, 1080, 1440}) {
            for (int fps : {30, 60}) {
                Exercise(dll, {edge * 16 / 9, edge, fps, MEDIASUBTYPE_NV12}, true);
                Exercise(dll, {edge, edge * 16 / 9, fps, MEDIASUBTYPE_NV12}, true);
            }
        }
    } catch (const std::exception& error) {
        std::fprintf(stderr, "FAIL %s\n", error.what());
        status = 1;
    }
    if (SUCCEEDED(com)) CoUninitialize();
    if (dll) FreeLibrary(dll);
    DeleteTimerQueueTimer(nullptr, timer, INVALID_HANDLE_VALUE);
    return status;
}
