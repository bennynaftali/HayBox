/* Frame1 button tester: a diagnostic app at 0x08020000, installed by the web configurator
 * (Troubleshooting and recovery -> Test the buttons), which then talks to it over USB serial and
 * shows each button as it's pressed. Used to find buttons that don't reach the chip, or a board
 * wired differently from the map in ../config.cpp, without test equipment.
 *
 * Protocol: text lines. The page sends "hello"; the tester answers
 *   TESTER 1 low|high          switch polarity from the straps (high = the Heavy's optical switches)
 *   HELD <name> <pin>          buttons pressed right now
 *   LOW <pin> [name]           other pins reading low (straps, joybus, unknown)
 *   READY
 * and from then on streams
 *   PRESS <name> <pin> / RELEASE <name> <pin>   buttons
 *   PIN <pin> <name|-> HIGH|LOW                 any other pin
 *   NOISY <pin>                                 a pin flickering too fast to report, ignored from now on
 * "dfu" restarts into the ROM update mode (the app's own flag check handles it behind any
 * bootloader), so the page can go straight on to reinstalling HayBox.
 *
 * Only reads: pins HayBox drives for USB, the line switch, switch power, the crystal and
 * debugging are left exactly as board_gpio_init() sets them; every other pin becomes an input
 * with a pull-up. It never touches flash, so saved settings stay as they were. */

#include "board.hpp"
#include "frame1_board.hpp"
#include "gpio.hpp"
#include "usb.hpp"

#include <tusb.h>

/* The name in the serial port picker (see usb_descriptors.cpp). */
extern "C" const char *const g_usb_cdc_product = "Frame1 Button Tester";

static bool skipped(uint pin) {
    switch (pin) {
        case PA(11): case PA(12):              // USB D- / D+
        case PA(13): case PA(14):              // SWD
        case PC(9): case PC(11):               // line switch
        case PC(14): case PC(15):              // D+ pull-up enable, LSE
        case PC(10):                           // driven low by the stock firmware; purpose unknown
        case PC(7): case PC(8):                // switch power, driven high by board_gpio_init()
        case PF(0): case PF(1):                // HSE crystal
            return true;
        // Not bonded out on the LQFP100 (STM32F303VE has PF0-2, PF4, PF6, PF9, PF10 only).
        case PF(3): case PF(5): case PF(7): case PF(8):
        case PF(11): case PF(12): case PF(13): case PF(14): case PF(15):
            return true;
        default:
            return false;
    }
}

/* The map in ../config.cpp, to name the pins we expect. */
static const char *expected_name(uint pin) {
    switch (pin) {
        case PE(2): return "Right";     case PE(3): return "Down";     case PE(4): return "Left";
        case PE(5): return "L";         case PC(4): return "ModX";     case PC(5): return "ModY";
        case PD(2): return "Start";     case PB(1): return "A";        case PB(0): return "CDown";
        case PB(2): return "CLeft";     case PE(8): return "CUp";      case PE(7): return "CRight";
        case PE(15): return "B";        case PE(13): return "X";       case PE(11): return "Z";
        case PE(9): return "Up";        case PB(10): return "R";       case PE(14): return "Y";
        case PE(12): return "LS";       case PE(10): return "MS";
        case PB(12): return "strapA";   case PB(13): return "strapB";
        case PD(3): return "joybus";
        default: return nullptr;
    }
}

static constexpr uint PIN_COUNT = 6 * 16;

/* A button from the map (not a strap or the joybus line). */
static bool is_button(uint pin) {
    return expected_name(pin) && pin != PB(12) && pin != PB(13) && pin != PD(3);
}

/* Switch polarity, from the straps as the app reads them: PB12/PB13 both low = active-high
 * switches (the Heavy's optical ones), otherwise active-low. */
static bool active_high = false;

/* ---- serial output ------------------------------------------------------------------------ */

static char out[4096];
static uint out_head = 0, out_tail = 0;
static bool listening = false; // the page said hello: stream events

static void put(const char *s) {
    for (; *s; s++) {
        uint next = (out_head + 1) % sizeof(out);
        if (next == out_tail) return; // full: drop
        out[out_head] = *s;
        out_head = next;
    }
}

static void put_pin(uint pin) {
    char s[5] = { 'P', (char)('A' + pin / 16), 0, 0, 0 };
    uint n = pin % 16;
    if (n >= 10) {
        s[2] = '1';
        s[3] = (char)('0' + n - 10);
    } else {
        s[2] = (char)('0' + n);
    }
    put(s);
}

/* Send what fits; never block (the page may not be reading yet). */
static void send_task() {
    if (!tud_cdc_connected()) {
        out_tail = out_head; // nobody listening: drop
        listening = false;
        return;
    }
    while (out_tail != out_head) {
        uint end = out_head > out_tail ? out_head : sizeof(out);
        uint n = tud_cdc_write(&out[out_tail], end - out_tail);
        if (n == 0) break;
        out_tail = (out_tail + n) % sizeof(out);
    }
    tud_cdc_write_flush();
}

/* ---- scanning ------------------------------------------------------------------------------- */

static bool stable[PIN_COUNT];    // debounced level
static bool raw_prev[PIN_COUNT];
static uint32_t changed_at[PIN_COUNT];
static uint16_t flips[PIN_COUNT]; // debounced changes in the current second
static bool noisy[PIN_COUNT];

static bool read_pin(uint pin) {
    return gpio::read_digital(pin);
}

void setup() {
    for (uint pin = 0; pin < PIN_COUNT; pin++) {
        if (!skipped(pin)) gpio::init_pin(pin, gpio::GpioMode::GPIO_INPUT_PULLUP);
    }
    usb_init(UsbMode::CDC);
    delay(5);
    for (uint pin = 0; pin < PIN_COUNT; pin++) {
        stable[pin] = raw_prev[pin] = read_pin(pin);
    }
    active_high = !stable[PB(12)] && !stable[PB(13)];
}

/* The answer to "hello": polarity and the current state, then events from here on. */
static void hello() {
    put(active_high ? "TESTER 1 high\n" : "TESTER 1 low\n");
    for (uint pin = 0; pin < PIN_COUNT; pin++) {
        if (skipped(pin)) continue;
        if (is_button(pin)) {
            if (stable[pin] == active_high) {
                put("HELD ");
                put(expected_name(pin));
                put(" ");
                put_pin(pin);
                put("\n");
            }
        } else if (!stable[pin]) {
            put("LOW ");
            put_pin(pin);
            const char *name = expected_name(pin);
            if (name) { put(" "); put(name); }
            put("\n");
        }
    }
    put("READY\n");
    listening = true;
}

static void command_task() {
    static char line[16];
    static uint len = 0;
    while (usb_cdc_available()) {
        int c = usb_cdc_read();
        if (c < 0) break;
        if (c != '\n' && c != '\r') {
            if (len < sizeof(line) - 1) line[len++] = (char)c;
            continue;
        }
        line[len] = 0;
        len = 0;
        if (!strcmp(line, "hello")) {
            hello();
        } else if (!strcmp(line, "dfu")) {
            send_task();
            delay(20);
            reboot_to_dfu();
        }
    }
}

void loop() {
    usb_task();
    command_task();
    send_task();

    const uint32_t now = millis();
    static uint32_t second = 0;
    if (now - second >= 1000) {
        second = now;
        for (uint pin = 0; pin < PIN_COUNT; pin++) flips[pin] = 0;
    }

    for (uint pin = 0; pin < PIN_COUNT; pin++) {
        if (skipped(pin) || noisy[pin]) continue;
        bool level = read_pin(pin);
        if (level != raw_prev[pin]) {
            raw_prev[pin] = level;
            changed_at[pin] = now;
            continue;
        }
        if (level == stable[pin] || now - changed_at[pin] < 15) continue;

        stable[pin] = level;
        if (!listening) continue;
        if (++flips[pin] > 20) {
            noisy[pin] = true;
            put("NOISY ");
            put_pin(pin);
            put("\n");
            continue;
        }
        if (is_button(pin)) {
            put(level == active_high ? "PRESS " : "RELEASE ");
            put(expected_name(pin));
            put(" ");
            put_pin(pin);
        } else {
            const char *name = expected_name(pin);
            put("PIN ");
            put_pin(pin);
            put(" ");
            put(name ? name : "-");
            put(level ? " HIGH" : " LOW");
        }
        put("\n");
    }
}
