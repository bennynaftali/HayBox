# Applies the Cortex-M4F hard-float flags to the link step too (PlatformIO's bare-metal
# builder only passes -mcpu/-mthumb), so libc/libm are picked from the hard-float multilib.
import os

Import("env")

# CMSIS core and STM32F3 device headers from the packages pinned in platform_packages.
platform = env.PioPlatform()
env.Append(CPPPATH=[
    os.path.join(platform.get_package_dir("framework-cmsis"), "CMSIS", "Core", "Include"),
    os.path.join(platform.get_package_dir("framework-cmsis-stm32f3"), "Include"),
])

fpu_flags = ["-mfpu=fpv4-sp-d16", "-mfloat-abi=hard"]
env.Append(ASFLAGS=fpu_flags, LINKFLAGS=fpu_flags + ["--specs=nano.specs", "--specs=nosys.specs"])
env.Append(CXXFLAGS=["-fno-threadsafe-statics", "-fno-use-cxa-atexit"])

# Also emit firmware.hex: the Frame1 Firmware Updater / STM32CubeProgrammer take Intel HEX, which
# carries the load address (0x08020000 vs 0x08000000) so the image can't land in the wrong place.
env.AddPostAction(
    "$BUILD_DIR/${PROGNAME}.elf",
    env.VerboseAction(
        '"$OBJCOPY" -O ihex "$BUILD_DIR/${PROGNAME}.elf" "$BUILD_DIR/${PROGNAME}.hex"',
        "Building $BUILD_DIR/${PROGNAME}.hex",
    ),
)
