#!/usr/bin/env python3
"""Convert local MIT KEMAR, SADIE II D1 and CIPIC HRIRs for Cargo."""

import argparse
import hashlib
from io import BytesIO
import math
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

import h5py
import numpy as np
from scipy.signal import resample_poly
from scipy.io import loadmat, wavfile

RATE = 48000
TAPS = 256
# SOFA azimuth is positive towards the listener's left.
AZIMUTHS = (30, -30, 110, -110, 0)
NO_DELAY = (0.0, 0.0)


def kemar_responses(path):
    with ZipFile(path) as archive:
        members = {PurePosixPath(member).name.lower(): member for member in archive.namelist()}
        for angle in AZIMUTHS:
            name = f"h0e{abs(angle):03}a"
            if f"{name}.wav" in members:
                member = members[f"{name}.wav"]
                rate, stereo = wavfile.read(BytesIO(archive.read(member)))
            elif f"{name}.dat" in members:
                member = members[f"{name}.dat"]
                rate = 44100
                stereo = np.frombuffer(archive.read(member), dtype=">i2").reshape((-1, 2))
            else:
                raise ValueError(f"MIT KEMAR response {name} is missing")
            if rate != 44100 or stereo.shape != (128, 2) or stereo.dtype.kind != "i" or stereo.dtype.itemsize != 2:
                raise ValueError(f"Expected 128 stereo PCM16 frames at 44.1 kHz in {member}")
            pair = stereo.T.astype(np.float64) / 32768
            # MIT compact contains 0..180 clockwise, the opposite sign to SOFA.
            yield pair[::-1] if angle > 0 else pair, rate, NO_DELAY


def ku100_responses(path):
    with h5py.File(path, "r") as sofa:
        source = sofa["SourcePosition"]
        if source.attrs["Type"] not in ("spherical", b"spherical"):
            raise ValueError("Expected spherical SOFA positions")
        (rate,) = np.unique(sofa["Data.SamplingRate"][:])
        if int(rate) != rate:
            raise ValueError("Expected an integer sample rate")
        positions = source[:]
        impulses = sofa["Data.IR"]
        if impulses.ndim != 3 or impulses.shape[0] != len(positions) or impulses.shape[1] != 2:
            raise ValueError("Expected one two-ear impulse response per position")
        delay_data = sofa["Data.Delay"]
        units = delay_data.attrs.get("Units", "sample")
        if isinstance(units, bytes):
            units = units.decode()
        if units not in ("s", "second", "seconds", "sample", "samples"):
            raise ValueError(f"Unsupported delay units {units!r}")
        delays = np.broadcast_to(delay_data[:], impulses.shape[:2])
        for angle in AZIMUTHS:
            bearings = (positions[:, 0] - angle + 180) % 360 - 180
            distances = np.hypot(bearings, positions[:, 1])
            index = np.argmin(distances)
            if distances[index] > 3.0:
                raise ValueError(f"No measurement within 3° of azimuth {angle}")
            delay = delays[index]
            if units in ("s", "second", "seconds"):
                delay = delay * rate
            print(f"SADIE II D1 {angle:+}° ← az {positions[index, 0]:g}°, el {positions[index, 1]:g}°")
            yield impulses[index], int(rate), delay


def cipic_responses(path):
    subject = loadmat(path, variable_names=["hrir_l", "hrir_r"])
    left, right = subject["hrir_l"], subject["hrir_r"]
    if left.shape != (25, 50, 200) or right.shape != left.shape:
        raise ValueError("Expected CIPIC HRIR arrays shaped [25, 50, 200]")
    lateral_angles = np.array([-80, -65, -55, *range(-45, 46, 5), 55, 65, 80])
    polar_angles = -45 + np.arange(50) * (360 / 64)
    for angle in AZIMUTHS:
        # On the horizontal plane, rear positions have polar angle 180°.
        # CIPIC lateral angles are positive toward the right ear.
        lateral = -math.degrees(math.asin(math.sin(math.radians(angle))))
        rear = abs(angle) > 90
        az = np.argmin(np.abs(lateral_angles - lateral))
        el = np.argmin(np.abs(polar_angles - (180 if rear else 0)))
        measured = -int(lateral_angles[az])
        if rear:
            measured = int(math.copysign(180 - abs(measured), measured))
        print(f"CIPIC {angle:+}° ← az {measured:+}°, el 0°")
        # The timing is already in hrir_l/hrir_r. ITD describes those samples.
        yield np.stack((left[az, el], right[az, el])), 44100, NO_DELAY


def prepare(responses):
    converted = []
    samples_and_delays = list(responses)
    common_delay = min(min(delay) * RATE / rate for _, rate, delay in samples_and_delays)
    for pair, rate, delays in samples_and_delays:
        common = math.gcd(rate, RATE)
        for ear, delay in zip(pair, delays):
            resampled = resample_poly(ear, RATE // common, rate // common) * rate / RATE
            start = delay * RATE / rate - common_delay
            times = np.arange(len(resampled) + math.ceil(start)) - start
            converted.append(np.interp(times, np.arange(len(resampled)), resampled, left=0, right=0))
    # Remove the same leading acoustic delay from all channels, preserving ITD.
    onset = min(np.flatnonzero(np.abs(ear) > np.max(np.abs(ear)) * 0.05)[0] for ear in converted)
    trim = max(0, onset - 1)
    bank = np.zeros((10, TAPS))
    for index, ear in enumerate(converted):
        cropped = ear[trim:trim + TAPS]
        bank[index, :len(cropped)] = cropped
    bank[:, -20:] *= (1 + np.cos(np.linspace(0, np.pi, 20))) / 2
    # One gain per profile preserves measured interaural levels.
    center = np.fft.rfft(bank[-2:], n=1024)
    bank *= 0.80 / np.sqrt(np.mean(np.abs(center[:, 4:180]) ** 2))
    if not np.isfinite(bank).all() or np.max(np.abs(bank)) > 4:
        raise ValueError("Invalid HRIR bank")
    return bank.astype("<f4").tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kemar", type=Path, required=True, help="MIT KEMAR compact.zip")
    parser.add_argument("--ku100", type=Path, required=True, help="SADIE II D1 48 kHz HRIR SOFA")
    parser.add_argument("--cipic", type=Path, required=True, help="CIPIC subject_003/hrir_final.mat")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    results = {
        "kemar": prepare(kemar_responses(args.kemar)),
        "ku100": prepare(ku100_responses(args.ku100)),
        "cipic": prepare(cipic_responses(args.cipic)),
    }
    args.output.mkdir(parents=True, exist_ok=True)
    for profile, data in results.items():
        path = args.output / f"{profile}.f32le"
        temporary = path.with_suffix(".tmp")
        temporary.write_bytes(data)
        temporary.replace(path)
        print(f"{path} {len(data)} bytes SHA-256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__":
    main()
