#pragma once

#include <windows.h>
#include <cstddef>
#include <cstring>
#include <cwchar>
#include <stdexcept>
#include <string>

namespace boba {
inline constexpr wchar_t QueueName[] = L"Local\\Boba.VirtualCamera.NV12.v1";
inline constexpr int FrameRate = 60;
inline constexpr size_t FrameBytes = 2560u * 1440u * 3 / 2;

inline bool NativeSize(int width, int height) noexcept {
    return (width == 2560 && height == 1440) || (width == 1440 && height == 2560);
}

inline bool ValidSize(int width, int height) noexcept {
    return NativeSize(width, height) ||
        (width == 1920 && height == 1080) || (width == 1080 && height == 1920) ||
        (width == 1280 && height == 720) || (width == 720 && height == 1280);
}

inline size_t PayloadBytes(int width, int height) noexcept {
    return size_t(width) * height * 3 / 2;
}

namespace frames {
constexpr LONG Magic = 0x31424f42; // BOB1
constexpr ULONGLONG MaxAgeMs = 900;
constexpr LONG MaxSequence = 2147483646; // divisible by three, zero means invalid

// Fixed local-session wire format. No pointer, byte count, or offset comes from
// the sender. Keep the original 1440p slot stride and header offsets even
// for smaller tightly packed frames. Legacy readers ignore unknown sizes.
struct Channel {
    volatile LONG magic;
    volatile LONG sequence;
    volatile LONG width;
    volatile LONG height;
    volatile LONG interval;
    volatile LONG stamp[3];
    volatile ULONGLONG tick[3];
    volatile LONG fixedFormat;
    BYTE reserved[4];
    BYTE pixels[3][FrameBytes];
};
static_assert(offsetof(Channel, pixels) == 64);
static_assert(sizeof(Channel) == 64 + 3 * FrameBytes);
} // namespace frames

class FrameWriter {
    HANDLE owner = nullptr;
    HANDLE mapping = nullptr;
    frames::Channel* view = nullptr;
    LONG sequence = 0;
    size_t bytes;

public:
    FrameWriter(int width, int height, const wchar_t* name = QueueName, int fps = 0) {
        if (!ValidSize(width, height) || !name || !*name || (fps && fps != 30 && fps != 60))
            throw std::runtime_error("Invalid virtual camera format or queue");
        bytes = PayloadBytes(width, height);
        // Only the producer holds this named object. Readers may keep the
        // mapping alive across a crash, but never prevent a new writer.
        const auto lockName = std::wstring(name) + L".Writer";
        owner = CreateMutexW(nullptr, FALSE, lockName.c_str());
        if (!owner) throw std::runtime_error("Cannot create virtual camera writer lock");
        if (GetLastError() == ERROR_ALREADY_EXISTS) {
            CloseHandle(owner);
            throw std::runtime_error("Boba Virtual Camera is already in use");
        }
        mapping = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
            0, sizeof(frames::Channel), name);
        if (mapping) view = static_cast<frames::Channel*>(
            MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, sizeof(frames::Channel)));
        if (!view) {
            if (mapping) CloseHandle(mapping);
            CloseHandle(owner);
            throw std::runtime_error("Cannot map virtual camera frames");
        }
        InterlockedExchange(&view->magic, 0);
        for (auto& stamp : view->stamp) InterlockedExchange(&stamp, 0);
        // Preserve the sequence across restarts to invalidate in-flight reads.
        const LONG previous = view->sequence;
        if (previous > 0 && previous <= frames::MaxSequence) sequence = previous;
        view->width = width;
        view->height = height;
        view->interval = 10000000 / (fps ? fps : FrameRate);
        view->fixedFormat = fps ? 1 : 0;
    }
    FrameWriter(const FrameWriter&) = delete;
    FrameWriter& operator=(const FrameWriter&) = delete;

    ~FrameWriter() {
        InterlockedExchange(&view->magic, 0);
        view->fixedFormat = 0;
        for (auto& stamp : view->stamp) InterlockedExchange(&stamp, 0);
        SecureZeroMemory(view->pixels, sizeof(view->pixels));
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        CloseHandle(owner);
    }

    void Publish(const BYTE* source) noexcept {
        sequence = sequence == frames::MaxSequence ? 1 : sequence + 1;
        const LONG slot = sequence % 3;
        InterlockedExchange(&view->stamp[slot], 0);
        std::memcpy(view->pixels[slot], source, bytes);
        view->tick[slot] = GetTickCount64();
        InterlockedExchange(&view->stamp[slot], sequence);
        InterlockedExchange(&view->sequence, sequence);
        InterlockedExchange(&view->magic, frames::Magic);
    }
};

class FrameReader {
    wchar_t name[MAX_PATH]{};
    HANDLE mapping = nullptr;
    const frames::Channel* view = nullptr;

    bool Open() noexcept {
        if (view) return true;
        if (!*name) return false;
        mapping = OpenFileMappingW(FILE_MAP_READ, FALSE, name);
        if (!mapping) return false;
        view = static_cast<const frames::Channel*>(
            MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, sizeof(frames::Channel)));
        if (!view) Close();
        return view != nullptr;
    }

    void Close() noexcept {
        if (view) UnmapViewOfFile(view);
        if (mapping) CloseHandle(mapping);
        view = nullptr;
        mapping = nullptr;
    }

    bool Snapshot(BYTE* dest, int& width, int& height, LONG* lockedInterval = nullptr) noexcept {
        if (!Open()) return false;
        // Aligned 32-bit loads plus barriers work on a read-only mapping.
        // A slow consumer must retry if the producer reused its slot during
        // the copy. Never block the producer waiting for a consumer.
        for (int attempt = 0; attempt < 2; ++attempt) {
            if (view->magic != frames::Magic) break;
            MemoryBarrier();
            const LONG sequence = view->sequence;
            if (sequence <= 0 || sequence > frames::MaxSequence) break;
            const LONG slot = sequence % 3;
            if (view->stamp[slot] != sequence) continue;
            MemoryBarrier();
            const int w = view->width, h = view->height;
            const LONG interval = view->fixedFormat == 1 ? view->interval : 0;
            const ULONGLONG tick = view->tick[slot];
            if (!ValidSize(w, h) || GetTickCount64() - tick > frames::MaxAgeMs) break;
            if (dest && (w != width || h != height)) return false;
            if (dest) std::memcpy(dest, view->pixels[slot], PayloadBytes(w, h));
            MemoryBarrier();
            if (view->stamp[slot] != sequence || view->magic != frames::Magic) continue;
            if (GetTickCount64() - tick > frames::MaxAgeMs) break;
            width = w;
            height = h;
            if (lockedInterval)
                *lockedInterval = interval == 10000000 / 30 || interval == 10000000 / 60 ? interval : 0;
            return true;
        }
        Close();
        return false;
    }

public:
    explicit FrameReader(const wchar_t* queue = QueueName) noexcept {
        if (queue && std::wcslen(queue) < MAX_PATH) wcscpy_s(name, queue);
    }
    FrameReader(const FrameReader&) = delete;
    FrameReader& operator=(const FrameReader&) = delete;
    ~FrameReader() { Close(); }

    bool Size(int& width, int& height, LONG* lockedInterval = nullptr) noexcept {
        return Snapshot(nullptr, width, height, lockedInterval);
    }
    // The caller supplies a full NV12 frame and must discard it on failure.
    bool Read(BYTE* dest, int width, int height) noexcept {
        return dest && ValidSize(width, height) && Snapshot(dest, width, height);
    }
};
} // namespace boba
