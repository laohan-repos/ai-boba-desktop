// The installer and in-app repair use the same registration rules. A second
// app can share a registered local DLL only when it matches its own bytes.
#define WIN32_LEAN_AND_MEAN
#include "BobaCamera.h"
#include <dshow.h>
#include <wrl/client.h>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <memory>
#include <string>

namespace {
using Microsoft::WRL::ComPtr;
std::wstring Guid(REFGUID value) {
    wchar_t text[40]{};
    StringFromGUID2(value, text, 40);
    return text;
}
const std::wstring id = Guid(BobaCameraId);
const std::wstring category = L"CLSID\\" + Guid(CLSID_VideoInputDeviceCategory);
const std::wstring instance = category + L"\\Instance\\" + id;
const std::wstring classKey = L"CLSID\\" + id;
const std::wstring server = classKey + L"\\InprocServer32";
const std::wstring root = L"Software\\Classes\\";
// Workbench 1.2.1 also understands this value when uninstalling the owner.
constexpr wchar_t alternate[] = L"WorkbenchPreviousCamera";

std::wstring DllPath() {
    wchar_t path[32768];
    auto length = GetModuleFileNameW(nullptr, path, static_cast<DWORD>(std::size(path)));
    if (!length || length == std::size(path)) return {};
    std::wstring file(path, length);
    return file.substr(0, file.find_last_of(L'\\') + 1) + BobaCameraFile;
}

bool SamePath(const std::wstring& a, const std::wstring& b) {
    return _wcsicmp(a.c_str(), b.c_str()) == 0;
}

// Compare as data before letting COM use a path from another installation.
// A matching filename or class ID alone cannot guarantee the frame formats.
bool MatchingCopy(const std::wstring& bundled, const std::wstring& candidate) {
    if (candidate.size() < 4 || candidate[1] != L':' || candidate[2] != L'\\' ||
        !SamePath(candidate.substr(candidate.find_last_of(L'\\') + 1), BobaCameraFile)) return false;
    const auto drive = GetDriveTypeW(candidate.substr(0, 3).c_str());
    if (drive != DRIVE_FIXED && drive != DRIVE_REMOVABLE) return false;
    auto open = [](const std::wstring& file) {
        HANDLE handle = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
        return std::unique_ptr<void, decltype(&CloseHandle)>(
            handle == INVALID_HANDLE_VALUE ? nullptr : handle, CloseHandle);
    };
    auto a = open(bundled), b = open(candidate);
    LARGE_INTEGER size{}, other{};
    if (!a || !b || !GetFileSizeEx(a.get(), &size) || !GetFileSizeEx(b.get(), &other) ||
        size.QuadPart <= 0 || size.QuadPart != other.QuadPart) return false;
    BYTE first[16384], second[16384];
    for (auto left = size.QuadPart; left > 0;) {
        const DWORD count = left < sizeof(first) ? static_cast<DWORD>(left) : sizeof(first);
        DWORD readA = 0, readB = 0;
        if (!ReadFile(a.get(), first, count, &readA, nullptr) || readA != count ||
            !ReadFile(b.get(), second, count, &readB, nullptr) || readB != count ||
            std::memcmp(first, second, count) != 0) return false;
        left -= count;
    }
    return true;
}

// Validate the actual class factory before recording its path.
bool Loadable(const std::wstring& file) {
    auto mod = LoadLibraryExW(file.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!mod) return false;
    auto getClass = reinterpret_cast<decltype(&DllGetClassObject)>(GetProcAddress(mod, "DllGetClassObject"));
    ComPtr<IClassFactory> factory;
    bool ok = getClass && SUCCEEDED(getClass(BobaCameraId, IID_PPV_ARGS(&factory))) && factory;
    factory.Reset();
    FreeLibrary(mod);
    return ok;
}

std::wstring Read(HKEY base, const std::wstring& key, const wchar_t* name = nullptr) {
    wchar_t value[32768]{};
    DWORD size = sizeof(value);
    if (RegGetValueW(base, key.c_str(), name, RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, nullptr, value, &size)
        != ERROR_SUCCESS) return {};
    return value;
}
bool Write(const std::wstring& key, const wchar_t* name, const std::wstring& value) {
    HKEY handle = nullptr;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, (root + key).c_str(), 0, nullptr, 0,
            KEY_SET_VALUE | KEY_WOW64_64KEY, nullptr, &handle, nullptr) != ERROR_SUCCESS) return false;
    auto status = RegSetValueExW(handle, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(value.c_str()),
        static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(handle);
    return status == ERROR_SUCCESS;
}
bool Remove(const std::wstring& key) {
    auto status = RegDeleteKeyExW(HKEY_CURRENT_USER, (root + key).c_str(), KEY_WOW64_64KEY, 0);
    return status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND;
}
void PruneIfEmpty(const std::wstring& key) {
    HKEY handle = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, (root + key).c_str(), 0, KEY_READ | KEY_WOW64_64KEY, &handle) != ERROR_SUCCESS)
        return;
    DWORD children = 0, values = 0;
    LONG result = RegQueryInfoKeyW(handle, nullptr, nullptr, nullptr, &children, nullptr, nullptr,
                                   &values, nullptr, nullptr, nullptr, nullptr);
    RegCloseKey(handle);
    if (result == ERROR_SUCCESS && !children && !values) Remove(key);
}
void ForgetAlternate() {
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, (root + server).c_str(), 0,
                      KEY_SET_VALUE | KEY_WOW64_64KEY, &key) != ERROR_SUCCESS) return;
    RegDeleteValueW(key, alternate);
    RegCloseKey(key);
}
bool Unregister(const std::wstring& file) {
    const auto current = Read(HKEY_CURRENT_USER, root + server);
    const auto other = Read(HKEY_CURRENT_USER, root + server, alternate);
    if (!SamePath(current, file)) {
        // Uninstalling the second app must leave the device untouched.
        if (SamePath(other, file)) ForgetAlternate();
        return true;
    }
    if (!SamePath(other, file) && MatchingCopy(file, other)) {
        // Recheck on removal: the second app may have been moved or updated.
        if (!Write(server, nullptr, other)) return false;
        ForgetAlternate();
        return true;
    }
    if (!Remove(instance)) return false;
    PruneIfEmpty(category + L"\\Instance");
    PruneIfEmpty(category);
    return Remove(server) && Remove(classKey);
}
bool Register(const std::wstring& file) {
    return Write(server, nullptr, file) && Write(server, L"ThreadingModel", L"Both") &&
        Write(classKey, nullptr, BobaCameraName) && Write(instance, L"CLSID", id) &&
        Write(instance, L"FriendlyName", BobaCameraName);
}

bool BindDevice() {
    ComPtr<ICreateDevEnum> system;
    ComPtr<IEnumMoniker> list;
    if (FAILED(CoCreateInstance(CLSID_SystemDeviceEnum, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&system))) ||
        system->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &list, 0) != S_OK) return false;
    ComPtr<IMoniker> device;
    while (list->Next(1, &device, nullptr) == S_OK) {
        ComPtr<IPropertyBag> bag;
        if (FAILED(device->BindToStorage(nullptr, nullptr, IID_PPV_ARGS(&bag)))) continue;
        VARIANT prop{};
        bool ours = SUCCEEDED(bag->Read(L"CLSID", &prop, nullptr)) && prop.vt == VT_BSTR &&
                    prop.bstrVal && _wcsicmp(prop.bstrVal, id.c_str()) == 0;
        VariantClear(&prop);
        if (!ours) continue;
        ComPtr<IBaseFilter> camera;
        return SUCCEEDED(device->BindToObject(nullptr, nullptr, IID_PPV_ARGS(&camera))) && camera;
    }
    return false;
}
} // namespace

bool CameraInstalled() {
    auto path = DllPath();
    const auto current = Read(HKEY_CLASSES_ROOT, server);
    if (path.empty() || (!SamePath(current, path) && !MatchingCopy(path, current)) ||
        Read(HKEY_CLASSES_ROOT, instance, L"FriendlyName") != BobaCameraName ||
        Read(HKEY_CLASSES_ROOT, instance, L"CLSID") != id) return false;
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) return false;
    bool available = BindDevice();
    CoUninitialize();
    return available;
}

int CameraCommand(const wchar_t* command) {
    auto path = DllPath();
    if (path.empty()) return 1;
    if (wcscmp(command, L"--uninstall") == 0) return Unregister(path) ? 0 : 1;
    if (wcscmp(command, L"--check-test") == 0) {
        std::cout << "{\"installed\":" << (Loadable(path) ? "true" : "false") << "}" << std::endl;
        return 0;
    }
    if (wcscmp(command, L"--install") != 0 || !Loadable(path)) return 1;
    const auto prior = Read(HKEY_CURRENT_USER, root + server);
    const bool shared = !SamePath(prior, path) && MatchingCopy(path, prior);
    // Leave a healthy owner in place, including older builds that require
    // an exact registry path. Its uninstaller can hand over to this copy.
    if (shared && CameraInstalled()) return Write(server, alternate, path) ? 0 : 1;
    if (Register(path) && CameraInstalled()) {
        if (shared) return Write(server, alternate, prior) ? 0 : 1;
        const auto other = Read(HKEY_CURRENT_USER, root + server, alternate);
        if (!other.empty() && (SamePath(other, path) || !MatchingCopy(path, other))) ForgetAlternate();
        return 0;
    }
    if (prior.empty()) Unregister(path);
    else Register(prior);
    std::cerr << "Unable to register the Boba capture device." << std::endl;
    return 1;
}
