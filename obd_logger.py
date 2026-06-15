"""
OBD-II Data Logger
Connects to an ELM327 Bluetooth adapter and logs live vehicle data to CSV.

Setup:
  pip install obd

Usage:
  - Pair the ELM327 adapter with your laptop via Bluetooth first
  - Find the serial port it creates (e.g. /dev/rfcomm0 on Linux, COMx on Windows)
  - Run this script with the car running
"""

import obd
import csv
import time
from datetime import datetime

# PIDs we're interested in - add more from obd.commands as needed
PIDS = {
    "rpm": obd.commands.RPM,
    "speed": obd.commands.SPEED,
    "coolant_temp": obd.commands.COOLANT_TEMP,
    "throttle": obd.commands.THROTTLE_POS,
    "engine_load": obd.commands.ENGINE_LOAD,
    "fuel_rate": obd.commands.FUEL_RATE,
    "engine_runtime": obd.commands.ENGINE_RUNTIME,
    "fuel_level": obd.commands.FUEL_LEVEL,
    "fuel_temp": obd.commands.FUEL_TEMP,
    "intake_temp": obd.commands.INTAKE_TEMP,
    "oil_temp": obd.commands.OIL_TEMP,
    "intake_air_temp": obd.commands.INTAKE_AIR_TEMP,
    "fuel_pressure": obd.commands.FUEL_PRESSURE,
    "barometric_pressure": obd.commands.BAROMETRIC_PRESSURE,
    "throttle_abs": obd.commands.THROTTLE_ABS,
}

LOG_FILE = "drive_log.csv"
POLL_INTERVAL = 0.5  # seconds


def connect():
    print("Connecting to OBD-II adapter...")
    connection = obd.OBD()  # auto-detects port

    if not connection.is_connected():
        print("Failed to connect. Check Bluetooth pairing and that the car is on.")
        return None

    print("Connected:", connection.port_name())
    return connection


def log_loop(connection):
    with open(LOG_FILE, mode="w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["timestamp"] + list(PIDS.keys()))

        print(f"Logging to {LOG_FILE}. Press Ctrl+C to stop.")
        try:
            while True:
                row = [datetime.now().isoformat()]

                for name, pid in PIDS.items():
                    response = connection.query(pid)
                    if response.is_null():
                        row.append(None)
                    else:
                        row.append(response.value.magnitude)

                writer.writerow(row)
                f.flush()
                print(row)

                time.sleep(POLL_INTERVAL)

        except KeyboardInterrupt:
            print("\nLogging stopped.")


if __name__ == "__main__":
    conn = connect()
    if conn:
        log_loop(conn)
