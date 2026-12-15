#pragma once
#include <windows.h>
#include <guiddef.h>

// This identifier belongs only to the Boba capture source (64-bit DirectShow).
inline constexpr CLSID BobaCameraId =
    {0xdb2043b5, 0xb64f, 0x4fb2, {0xb0, 0xf9, 0xa5, 0x20, 0x08, 0x3f, 0xcb, 0xd2}};
inline constexpr wchar_t BobaCameraName[] = L"播吧虚拟摄像头";
inline constexpr wchar_t BobaCameraFile[] = L"BobaCamera.dll";
