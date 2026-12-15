// A user-mode DirectShow capture source. No application code or GPU runtime is
// loaded in the receiving program. All input is a bounded, read-only NV12 frame.
#define WIN32_LEAN_AND_MEAN
#include "BobaCamera.h"
#include "BobaFrames.h"
#include <dshow.h>
#include <ks.h>
#include <ksmedia.h>
#include <wrl/client.h>
#include <atomic>
#include <algorithm>
#include <chrono>
#include <type_traits>
#include <mutex>
#include <new>
#include <thread>
#include <vector>

namespace {
using Microsoft::WRL::ComPtr;
using Lock = std::lock_guard<std::mutex>;
using Clock = std::chrono::steady_clock;
std::atomic<long> objects{0};
struct Tracked {
    Tracked() { ++objects; }
    ~Tracked() { --objects; }
};
#define REFERENCES() \
    std::atomic<ULONG> refs{1}; \
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs; } \
    ULONG STDMETHODCALLTYPE Release() override { ULONG n = --refs; if (!n) delete this; return n; }

constexpr GUID I420 = {0x30323449, 0, 0x0010, {0x80,0,0,0xaa,0,0x38,0x9b,0x71}};
constexpr REFERENCE_TIME Second = 10000000;
struct Format {
    int width = 2560, height = 1440;
    REFERENCE_TIME interval = Second / 60;
    GUID subtype = MEDIASUBTYPE_NV12;
    LONG bytes() const { return width * height * 3 / 2; }
    DWORD bitrate() const { return static_cast<DWORD>(bytes() * 8LL * Second / interval); }
    bool matches(const Format& f) const {
        return width == f.width && height == f.height && subtype == f.subtype && interval == f.interval;
    }
};

// Legacy senders let the receiving app choose among the following formats.
constexpr int FormatCount = 24;
Format Capability(int index, bool portrait) {
    static constexpr int widths[] = {2560, 1920, 1280};
    static constexpr int heights[] = {1440, 1080, 720};
    int i = (index / 2) % 3;
    Format f{widths[i], heights[i], Second / ((index % 2) ? 30 : 60),
             ((index / 6) % 2) ? I420 : MEDIASUBTYPE_NV12};
    if (portrait != (index >= FormatCount / 2)) std::swap(f.width, f.height);
    return f;
}

HRESULT Describe(const Format& f, AM_MEDIA_TYPE* mt) {
    *mt = {};
    auto info = static_cast<VIDEOINFOHEADER*>(CoTaskMemAlloc(sizeof(VIDEOINFOHEADER)));
    if (!info) return E_OUTOFMEMORY;
    *info = {};
    info->AvgTimePerFrame = f.interval;
    info->dwBitRate = f.bitrate();
    auto& b = info->bmiHeader;
    b.biSize = sizeof(BITMAPINFOHEADER);
    b.biWidth = f.width;
    b.biHeight = f.height;
    b.biPlanes = 1;
    b.biBitCount = 12;
    b.biCompression = f.subtype.Data1;
    b.biSizeImage = f.bytes();
    mt->majortype = MEDIATYPE_Video;
    mt->subtype = f.subtype;
    mt->bFixedSizeSamples = TRUE;
    mt->lSampleSize = f.bytes();
    mt->formattype = FORMAT_VideoInfo;
    mt->cbFormat = sizeof(*info);
    mt->pbFormat = reinterpret_cast<BYTE*>(info);
    return S_OK;
}

HRESULT AllocateFormat(const Format& f, AM_MEDIA_TYPE** out) {
    if (!out) return E_POINTER;
    *out = static_cast<AM_MEDIA_TYPE*>(CoTaskMemAlloc(sizeof(AM_MEDIA_TYPE)));
    if (!*out) return E_OUTOFMEMORY;
    HRESULT hr = Describe(f, *out);
    if (FAILED(hr)) { CoTaskMemFree(*out); *out = nullptr; }
    return hr;
}

bool Parse(const AM_MEDIA_TYPE& mt, Format& f) {
    if (mt.majortype != MEDIATYPE_Video || mt.formattype != FORMAT_VideoInfo ||
        !mt.pbFormat || mt.cbFormat < sizeof(VIDEOINFOHEADER)) return false;
    const auto& v = *reinterpret_cast<const VIDEOINFOHEADER*>(mt.pbFormat);
    for (int i = 0; i < FormatCount; ++i) {
        auto option = Capability(i, false);
        if (option.subtype != mt.subtype || v.bmiHeader.biCompression != option.subtype.Data1 ||
            v.bmiHeader.biWidth != option.width || v.bmiHeader.biHeight != option.height) continue;
        if (v.AvgTimePerFrame && (v.AvgTimePerFrame < Second / 60 || v.AvgTimePerFrame > Second / 30 + 1)) return false;
        if (v.AvgTimePerFrame) option.interval = v.AvgTimePerFrame;
        f = option;
        return true;
    }
    return false;
}

// Nearest-neighbour on 2x2 blocks keeps the luma and chroma grids aligned.
// Fill unused space with limited-range black if the host still uses an old layout.
class Frames {
    boba::FrameReader reader;
    std::vector<BYTE> scratch;
    static void black(BYTE* dst, const Format& f) {
        size_t y = size_t(f.width) * f.height;
        memset(dst, 16, y);
        memset(dst + y, 128, y / 2);
    }
public:
    void fill(BYTE* dst, const Format& f) {
        int w = 0, h = 0;
        if (!reader.Size(w, h) || !boba::ValidSize(w, h)) {
            black(dst, f);
            return;
        }
        if (w == f.width && h == f.height && f.subtype == MEDIASUBTYPE_NV12) {
            if (!reader.Read(dst, w, h)) black(dst, f);
            return;
        }
        scratch.resize(size_t(w) * h * 3 / 2);
        if (!reader.Read(scratch.data(), w, h)) { black(dst, f); return; }
        int dw = f.width, dh = f.height;
        if (w * dh != h * dw) {
            black(dst, f);
            if (w * dh > h * dw) dh = (h * dw / w) & ~1;
            else dw = (w * dh / h) & ~1;
        }
        int left = ((f.width - dw) / 2) & ~1, top = ((f.height - dh) / 2) & ~1;
        auto src = scratch.data();
        auto chroma = dst + f.width * f.height;
        int cols[2560];
        for (int x = 0; x < dw; ++x) cols[x] = x * w / dw;
        for (int y = 0; y < dh; ++y) {
            int sy = y * h / dh;
            auto luma = dst + (top + y) * f.width + left;
            auto in = src + sy * w;
            if (dw == w) memcpy(luma, in, w);
            else for (int x = 0; x < dw; ++x) luma[x] = in[cols[x]];
            if (y & 1) continue;
            auto uv = src + w * h + (sy / 2) * w;
            int offset = ((top + y) / 2) * f.width + left;
            if (f.subtype == I420) {
                auto u = chroma + offset / 2;
                auto v = u + (f.width * f.height / 4);
                for (int x = 0; x < dw; x += 2) {
                    int sx = cols[x] & ~1;
                    u[x / 2] = uv[sx];
                    v[x / 2] = uv[sx + 1];
                }
            } else {
                auto out = chroma + offset;
                for (int x = 0; x < dw; x += 2) {
                    int sx = cols[x] & ~1;
                    out[x] = uv[sx];
                    out[x + 1] = uv[sx + 1];
                }
            }
        }
    }
};

template<class Interface, class Item>
class Enumerator final : public Interface, Tracked {
    ComPtr<IPin> pin;
    Format format;
    ULONG index;
public:
    Enumerator(IPin* p, const Format& f, ULONG i = 0) : pin(p), format(f), index(i) {}
    REFERENCES()
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (id != IID_IUnknown && id != __uuidof(Interface)) return E_NOINTERFACE;
        *out = static_cast<Interface*>(this);
        AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Next(ULONG count, Item** items, ULONG* fetched) override {
        if (!items || (count != 1 && !fetched)) return E_POINTER;
        if (fetched) *fetched = 0;
        if (!count) return S_OK;
        if (index) return S_FALSE;
        if constexpr (std::is_same_v<Item, IPin>) pin.CopyTo(items);
        else {
            HRESULT hr = AllocateFormat(format, items);
            if (FAILED(hr)) return hr;
        }
        ++index;
        if (fetched) *fetched = 1;
        return count == 1 ? S_OK : S_FALSE;
    }
    HRESULT STDMETHODCALLTYPE Skip(ULONG count) override {
        if (!count) return S_OK;
        bool one = !index && count == 1;
        index = 1;
        return one ? S_OK : S_FALSE;
    }
    HRESULT STDMETHODCALLTYPE Reset() override { index = 0; return S_OK; }
    HRESULT STDMETHODCALLTYPE Clone(Interface** out) override {
        if (!out) return E_POINTER;
        *out = new(std::nothrow) Enumerator(pin.Get(), format, index);
        return *out ? S_OK : E_OUTOFMEMORY;
    }
};
using Pins = Enumerator<IEnumPins, IPin>;
using Types = Enumerator<IEnumMediaTypes, AM_MEDIA_TYPE>;

class Camera;
class Capture final : public IPin, public IAMStreamConfig, public IKsPropertySet {
    Camera& owner;
    bool fixed = false;
    Format preferred;
    Format format;
    ComPtr<IPin> peer;
    ComPtr<IMemInputPin> input;
    ComPtr<IMemAllocator> allocator;
    HANDLE cancel = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    std::thread worker;
    REFERENCE_TIME nextSample = 0; // Preserved across graph pause/resume, reset on Stop.

    int count() const { return fixed ? 2 : FormatCount; }
    Format capability(int index) const {
        if (!fixed) return Capability(index, preferred.height > preferred.width);
        auto result = preferred;
        result.subtype = index == 0 ? MEDIASUBTYPE_NV12 : I420;
        return result;
    }
    bool accepts(const AM_MEDIA_TYPE& mt, Format& result) const {
        if (!Parse(mt, result)) return false;
        if (!fixed) return true;
        if (result.width != preferred.width || result.height != preferred.height) return false;
        // Some clients round the 100 ns interval or leave it unspecified.
        auto interval = reinterpret_cast<const VIDEOINFOHEADER*>(mt.pbFormat)->AvgTimePerFrame;
        if (interval && (interval < preferred.interval - 1 || interval > preferred.interval + 1)) return false;
        result.interval = preferred.interval;
        return true;
    }

    void send() noexcept {
        HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        try {
            Frames frames;
            const auto start = Clock::now();
            const auto duration = std::chrono::nanoseconds(format.interval * 100);
            const auto base = nextSample;
            auto timestamp = base;
            while (WaitForSingleObject(cancel, 0) == WAIT_TIMEOUT) {
                ComPtr<IMediaSample> sample;
                if (FAILED(allocator->GetBuffer(&sample, nullptr, nullptr, 0))) break;
                BYTE* bytes = nullptr;
                if (sample->GetSize() < format.bytes() || FAILED(sample->GetPointer(&bytes))) break;
                frames.fill(bytes, format);
                auto end = timestamp + format.interval;
                sample->SetTime(&timestamp, &end);
                sample->SetActualDataLength(format.bytes());
                sample->SetSyncPoint(TRUE);
                sample->SetPreroll(FALSE);
                sample->SetDiscontinuity(timestamp == base);
                if (WaitForSingleObject(cancel, 0) != WAIT_TIMEOUT || input->Receive(sample.Get()) != S_OK) break;
                sample.Reset();
                // Drop missed time slots rather than sending an unbounded backlog.
                auto tick = (Clock::now() - start) / duration;
                timestamp = std::max<REFERENCE_TIME>(end, base + tick * format.interval);
                nextSample = timestamp;
                auto delay = start + std::chrono::nanoseconds((timestamp - base) * 100) - Clock::now();
                auto ms = std::chrono::ceil<std::chrono::milliseconds>(delay).count();
                if (ms > 0 && WaitForSingleObject(cancel, static_cast<DWORD>(ms)) != WAIT_TIMEOUT) break;
            }
        } catch (...) { /* Allocation failure: stop this consumer, never unwind into the host. */ }
        if (SUCCEEDED(com)) CoUninitialize();
    }
public:
    explicit Capture(Camera& camera) : owner(camera) {
        int w, h;
        LONG interval = 0;
        // Snapshot capabilities per client. A running graph must never change
        // buffer sizes on a sender restart. Frames::fill handles that case.
        if (boba::FrameReader().Size(w, h, &interval)) {
            fixed = interval != 0;
            preferred = fixed ? Format{w, h, interval, MEDIASUBTYPE_NV12} : Capability(0, h > w);
        }
        format = preferred;
    }
    ~Capture() { stop(); if (cancel) CloseHandle(cancel); }
    HRESULT start() {
        if (!input || worker.joinable()) return S_OK;
        if (!cancel) return E_OUTOFMEMORY;
        ResetEvent(cancel);
        HRESULT hr = allocator->Commit();
        if (FAILED(hr)) return hr;
        try { worker = std::thread(&Capture::send, this); }
        catch (...) { allocator->Decommit(); return E_OUTOFMEMORY; }
        return S_OK;
    }
    void stop(bool paused = false) {
        if (!worker.joinable() && !paused) nextSample = 0;
        if (!worker.joinable()) return;
        SetEvent(cancel);
        peer->BeginFlush();
        allocator->Decommit();
        worker.join();
        if (!paused) nextSample = 0;
        peer->EndFlush();
    }
    ULONG STDMETHODCALLTYPE AddRef() override;
    ULONG STDMETHODCALLTYPE Release() override;
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (id == IID_IUnknown || id == IID_IPin) *out = static_cast<IPin*>(this);
        else if (id == IID_IAMStreamConfig) *out = static_cast<IAMStreamConfig*>(this);
        else if (id == IID_IKsPropertySet) *out = static_cast<IKsPropertySet*>(this);
        else return E_NOINTERFACE;
        AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Connect(IPin* sink, const AM_MEDIA_TYPE* requested) override {
        if (!sink) return E_POINTER;
        if (peer) return VFW_E_ALREADY_CONNECTED;
        Format proposed = format;
        if (requested) {
            if (requested->pbFormat) {
                if (!accepts(*requested, proposed)) return VFW_E_TYPE_NOT_ACCEPTED;
            } else {
                if (requested->majortype != GUID_NULL && requested->majortype != MEDIATYPE_Video)
                    return VFW_E_TYPE_NOT_ACCEPTED;
                if (requested->formattype != GUID_NULL && requested->formattype != FORMAT_VideoInfo)
                    return VFW_E_TYPE_NOT_ACCEPTED;
                if (requested->subtype == I420 || requested->subtype == MEDIASUBTYPE_NV12)
                    proposed.subtype = requested->subtype;
                else if (requested->subtype != GUID_NULL) return VFW_E_TYPE_NOT_ACCEPTED;
            }
        }
        ComPtr<IMemInputPin> target;
        HRESULT hr = sink->QueryInterface(IID_PPV_ARGS(&target));
        if (FAILED(hr)) return hr;
        AM_MEDIA_TYPE mt;
        hr = Describe(proposed, &mt);
        if (FAILED(hr)) return hr;
        hr = sink->ReceiveConnection(this, &mt);
        CoTaskMemFree(mt.pbFormat);
        if (FAILED(hr)) return hr;
        ComPtr<IMemAllocator> alloc;
        hr = target->GetAllocator(&alloc);
        if (FAILED(hr) || !alloc)
            hr = CoCreateInstance(CLSID_MemoryAllocator, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&alloc));
        ALLOCATOR_PROPERTIES wanted{}, actual{};
        if (FAILED(target->GetAllocatorRequirements(&wanted))) wanted = {};
        wanted.cBuffers = std::max<LONG>(wanted.cBuffers, 3);
        wanted.cbBuffer = std::max<LONG>(wanted.cbBuffer, proposed.bytes());
        wanted.cbAlign = std::max<LONG>(wanted.cbAlign, 1);
        if (SUCCEEDED(hr)) hr = alloc->SetProperties(&wanted, &actual);
        if (SUCCEEDED(hr) && actual.cbBuffer < proposed.bytes()) hr = E_FAIL;
        if (SUCCEEDED(hr)) hr = target->NotifyAllocator(alloc.Get(), FALSE);
        if (FAILED(hr)) { sink->Disconnect(); return hr; }
        peer = sink;
        allocator = alloc;
        input = target;
        format = proposed;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE ReceiveConnection(IPin*, const AM_MEDIA_TYPE*) override { return E_UNEXPECTED; }
    HRESULT STDMETHODCALLTYPE Disconnect() override {
        if (!peer) return S_FALSE;
        if (worker.joinable()) return VFW_E_NOT_STOPPED;
        input.Reset();
        allocator.Reset();
        peer.Reset();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE ConnectedTo(IPin** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        return peer ? peer.CopyTo(out) : VFW_E_NOT_CONNECTED;
    }
    HRESULT STDMETHODCALLTYPE ConnectionMediaType(AM_MEDIA_TYPE* out) override {
        if (!out) return E_POINTER;
        return peer ? Describe(format, out) : VFW_E_NOT_CONNECTED;
    }
    HRESULT STDMETHODCALLTYPE QueryPinInfo(PIN_INFO* out) override;
    HRESULT STDMETHODCALLTYPE QueryDirection(PIN_DIRECTION* out) override {
        if (!out) return E_POINTER;
        *out = PINDIR_OUTPUT;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE QueryId(LPWSTR* out) override {
        if (!out) return E_POINTER;
        *out = static_cast<LPWSTR>(CoTaskMemAlloc(sizeof(L"Capture")));
        if (!*out) return E_OUTOFMEMORY;
        memcpy(*out, L"Capture", sizeof(L"Capture"));
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE QueryAccept(const AM_MEDIA_TYPE* mt) override {
        Format f;
        return mt && accepts(*mt, f) && (!peer || format.matches(f)) ? S_OK : S_FALSE;
    }
    HRESULT STDMETHODCALLTYPE EnumMediaTypes(IEnumMediaTypes** out) override {
        if (!out) return E_POINTER;
        *out = new(std::nothrow) Types(this, format);
        return *out ? S_OK : E_OUTOFMEMORY;
    }
    HRESULT STDMETHODCALLTYPE QueryInternalConnections(IPin**, ULONG*) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE EndOfStream() override { return E_UNEXPECTED; }
    HRESULT STDMETHODCALLTYPE BeginFlush() override { return E_UNEXPECTED; }
    HRESULT STDMETHODCALLTYPE EndFlush() override { return E_UNEXPECTED; }
    HRESULT STDMETHODCALLTYPE NewSegment(REFERENCE_TIME, REFERENCE_TIME, double) override { return E_UNEXPECTED; }
    HRESULT STDMETHODCALLTYPE SetFormat(AM_MEDIA_TYPE* mt) override {
        Format next = preferred;
        if (mt && !accepts(*mt, next)) return VFW_E_INVALIDMEDIATYPE;
        if (peer) return format.matches(next) ? S_OK : VFW_E_ALREADY_CONNECTED;
        format = next;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GetFormat(AM_MEDIA_TYPE** out) override { return AllocateFormat(format, out); }
    HRESULT STDMETHODCALLTYPE GetNumberOfCapabilities(int* count, int* size) override {
        if (!count || !size) return E_POINTER;
        *count = this->count();
        *size = sizeof(VIDEO_STREAM_CONFIG_CAPS);
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GetStreamCaps(int i, AM_MEDIA_TYPE** out, BYTE* data) override {
        if (!out || !data) return E_POINTER;
        *out = nullptr;
        if (i < 0 || i >= count()) return S_FALSE;
        auto f = capability(i);
        VIDEO_STREAM_CONFIG_CAPS caps{};
        caps.guid = FORMAT_VideoInfo;
        caps.InputSize = {f.width, f.height};
        caps.MinCroppingSize = caps.MaxCroppingSize = caps.InputSize;
        caps.MinOutputSize = caps.MaxOutputSize = caps.InputSize;
        caps.CropGranularityX = caps.CropGranularityY = 1;
        caps.CropAlignX = caps.CropAlignY = 1;
        caps.OutputGranularityX = caps.OutputGranularityY = 1;
        caps.MinFrameInterval = caps.MaxFrameInterval = f.interval;
        // The caps structure has signed fields. 1440p60 NV12 exceeds LONG_MAX.
        caps.MinBitsPerSecond = caps.MaxBitsPerSecond = static_cast<LONG>(std::min<DWORD>(f.bitrate(), LONG_MAX));
        memcpy(data, &caps, sizeof(caps));
        return AllocateFormat(f, out);
    }
    HRESULT STDMETHODCALLTYPE Set(REFGUID, DWORD, void*, DWORD, void*, DWORD) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE Get(REFGUID set, DWORD id, void*, DWORD, void* buffer, DWORD size, DWORD* used) override {
        if (set != AMPROPSETID_Pin) return E_PROP_SET_UNSUPPORTED;
        if (id != AMPROPERTY_PIN_CATEGORY) return E_PROP_ID_UNSUPPORTED;
        if (used) *used = sizeof(GUID);
        if (!buffer) return used ? S_OK : E_POINTER;
        if (size < sizeof(GUID)) return E_UNEXPECTED;
        memcpy(buffer, &PIN_CATEGORY_CAPTURE, sizeof(GUID));
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE QuerySupported(REFGUID set, DWORD id, DWORD* flags) override {
        if (!flags) return E_POINTER;
        *flags = 0;
        if (set != AMPROPSETID_Pin) return E_PROP_SET_UNSUPPORTED;
        if (id != AMPROPERTY_PIN_CATEGORY) return E_PROP_ID_UNSUPPORTED;
        *flags = KSPROPERTY_SUPPORT_GET;
        return S_OK;
    }
};

class Camera final : public IBaseFilter, public IAMFilterMiscFlags, Tracked {
    Capture pin{*this};
    ComPtr<IReferenceClock> clock;
    IFilterGraph* graph = nullptr;  // Graph owns the filter.
    wchar_t name[MAX_FILTER_NAME] = {};
    std::mutex stateLock;
    std::atomic<FILTER_STATE> state{State_Stopped};
public:
    Camera() { wcscpy_s(name, BobaCameraName); }
    REFERENCES()
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (id == IID_IUnknown || id == IID_IBaseFilter || id == IID_IMediaFilter || id == IID_IPersist)
            *out = static_cast<IBaseFilter*>(this);
        else if (id == IID_IAMFilterMiscFlags) *out = static_cast<IAMFilterMiscFlags*>(this);
        else return E_NOINTERFACE;
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE GetMiscFlags() override { return AM_FILTER_MISC_FLAGS_IS_SOURCE; }
    HRESULT STDMETHODCALLTYPE GetClassID(CLSID* id) override {
        if (!id) return E_POINTER;
        *id = BobaCameraId;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Stop() override {
        Lock guard(stateLock);
        pin.stop();
        state = State_Stopped;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Pause() override {
        Lock guard(stateLock);
        if (state == State_Running) pin.stop(true);
        state = State_Paused;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Run(REFERENCE_TIME) override {
        Lock guard(stateLock);
        HRESULT hr = pin.start();
        if (SUCCEEDED(hr)) state = State_Running;
        return hr;
    }
    HRESULT STDMETHODCALLTYPE GetState(DWORD, FILTER_STATE* out) override {
        if (!out) return E_POINTER;
        *out = state;
        return *out == State_Paused ? VFW_S_CANT_CUE : S_OK;
    }
    HRESULT STDMETHODCALLTYPE SetSyncSource(IReferenceClock* source) override {
        clock = source;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GetSyncSource(IReferenceClock** out) override {
        if (!out) return E_POINTER;
        return clock.CopyTo(out);
    }
    HRESULT STDMETHODCALLTYPE EnumPins(IEnumPins** out) override {
        if (!out) return E_POINTER;
        *out = new(std::nothrow) Pins(&pin, Format{});
        return *out ? S_OK : E_OUTOFMEMORY;
    }
    HRESULT STDMETHODCALLTYPE FindPin(LPCWSTR id, IPin** out) override {
        if (!out || !id) return E_POINTER;
        *out = nullptr;
        if (wcscmp(id, L"Capture")) return VFW_E_NOT_FOUND;
        *out = &pin;
        AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE QueryFilterInfo(FILTER_INFO* out) override {
        if (!out) return E_POINTER;
        wcscpy_s(out->achName, name);
        out->pGraph = graph;
        if (graph) graph->AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE JoinFilterGraph(IFilterGraph* parent, LPCWSTR display) override {
        graph = parent;
        wcsncpy_s(name, display ? display : BobaCameraName, _TRUNCATE);
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE QueryVendorInfo(LPWSTR*) override { return E_NOTIMPL; }
};

ULONG Capture::AddRef() { return owner.AddRef(); }
ULONG Capture::Release() { return owner.Release(); }
HRESULT Capture::QueryPinInfo(PIN_INFO* out) {
    if (!out) return E_POINTER;
    out->pFilter = &owner;
    owner.AddRef();
    out->dir = PINDIR_OUTPUT;
    wcscpy_s(out->achName, L"Capture");
    return S_OK;
}

class CameraFactory final : public IClassFactory, Tracked {
public:
    REFERENCES()
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (id != IID_IClassFactory && id != IID_IUnknown) return E_NOINTERFACE;
        *out = static_cast<IClassFactory*>(this);
        AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (outer) return CLASS_E_NOAGGREGATION;
        auto instance = new(std::nothrow) Camera;
        if (!instance) return E_OUTOFMEMORY;
        HRESULT hr = instance->QueryInterface(id, out);
        instance->Release();
        return hr;
    }
    HRESULT STDMETHODCALLTYPE LockServer(BOOL lock) override {
        objects += (lock ? 1 : -1);
        return S_OK;
    }
};
} // namespace

STDAPI DllGetClassObject(REFCLSID clsid, REFIID id, void** out) {
    if (!out) return E_POINTER;
    *out = nullptr;
    if (clsid != BobaCameraId) return CLASS_E_CLASSNOTAVAILABLE;
    auto factory = new(std::nothrow) CameraFactory;
    if (!factory) return E_OUTOFMEMORY;
    HRESULT hr = factory->QueryInterface(id, out);
    factory->Release();
    return hr;
}

STDAPI DllCanUnloadNow() {
    return objects.load() ? S_FALSE : S_OK;
}
