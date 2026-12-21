#!/bin/sh
# load PiLight's USB rules for galvo lasers now, so a card plugged in afterwards can be opened without a restart
udevadm control --reload-rules >/dev/null 2>&1 || true
udevadm trigger --subsystem-match=usb >/dev/null 2>&1 || true
exit 0
