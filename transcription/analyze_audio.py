import wave
import numpy as np

FILE = "sample.wav"
FRAME_MS = 20
THRESHOLD = 0.008
MIN_DURATION = 0.35
MAX_GAP = 0.30


def autocorrelation_fft(x):
    """Autokorelasi O(n log n) berbasis FFT untuk menghindari bottleneck O(n^2)."""
    n = 1 << (2 * len(x) - 1).bit_length()
    spectrum = np.fft.rfft(x, n=n)
    return np.fft.irfft(spectrum * np.conj(spectrum), n=n)[:len(x)]


def features(audio, rate, frame_size, a, b):
    x = audio[int(a * frame_size):int(b * frame_size)]
    if len(x) < 100:
        return None

    energy = float(np.sqrt(np.mean(x ** 2)))
    zcr = float(np.mean(np.abs(np.diff(np.sign(x))) > 0))

    x = x - np.mean(x)
    corr = autocorrelation_fft(x)
    low = int(rate / 300)
    high = min(int(rate / 70), len(corr) - 1)

    if high <= low:
        pitch = 0.0
    else:
        peak = int(np.argmax(corr[low:high])) + low
        pitch = float(rate / peak) if corr[peak] > 0 else 0.0

    return energy, zcr, pitch


def main():
    with wave.open(FILE, "rb") as w:
        rate = w.getframerate()
        audio = np.frombuffer(
            w.readframes(w.getnframes()), dtype=np.int16
        ).astype(np.float32) / 32768

    frame_size = int(rate * FRAME_MS / 1000)
    rms = []

    for i in range(0, len(audio) - frame_size, frame_size):
        frame = audio[i:i + frame_size]
        rms.append(np.sqrt(np.mean(frame ** 2)))

    rms = np.array(rms)
    active = rms > THRESHOLD

    segments = []
    start = None

    for i, value in enumerate(active):
        if value and start is None:
            start = i
        elif not value and start is not None:
            segments.append([start, i])
            start = None

    if start is not None:
        segments.append([start, len(active)])

    merged = []
    for seg in segments:
        if merged and (seg[0] - merged[-1][1]) * FRAME_MS / 1000 <= MAX_GAP:
            merged[-1][1] = seg[1]
        else:
            merged.append(seg)

    segments = []
    for a, b in merged:
        duration = (b - a) * FRAME_MS / 1000
        if duration >= MIN_DURATION:
            segments.append((a, b))

    print("\nVOXTEX - ANALISIS KELOMPOK SUARA")
    print("Durasi audio:", round(len(audio) / rate, 2), "detik")
    print("Jumlah segmen suara:", len(segments))

    results = []
    for number, (a, b) in enumerate(segments, 1):
        f = features(audio, rate, frame_size, a, b)
        if f:
            results.append((number, a, b, f))

    if len(results) < 2:
        print("\nData belum cukup untuk membandingkan suara.")
        return

    pitches = np.array([r[3][2] for r in results])
    zcrs = np.array([r[3][1] for r in results])

    p_scale = max(np.std(pitches), 20)
    z_scale = max(np.std(zcrs), 0.005)

    groups = []
    for item in results:
        _, _, _, (energy, zcr, pitch) = item
        chosen = None

        for group_id, group in enumerate(groups):
            gp = np.mean([g[3][2] for g in group])
            gz = np.mean([g[3][1] for g in group])
            distance = np.sqrt(
                ((pitch - gp) / p_scale) ** 2 +
                ((zcr - gz) / z_scale) ** 2
            )
            if distance < 1.0:
                chosen = group_id
                break

        if chosen is None:
            groups.append([item])
        else:
            groups[chosen].append(item)

    print("\nPERKIRAAN KELOMPOK SUARA:")
    print("Jumlah kelompok kandidat:", len(groups))

    for i, group in enumerate(groups, 1):
        print(f"\nKelompok {i}:")
        for number, a, b, _ in group:
            print(
                f"Segmen {number}: "
                f"{a * FRAME_MS / 1000:.2f} - "
                f"{b * FRAME_MS / 1000:.2f} detik"
            )

    print("\nCATATAN: Ini hanya pengelompokan eksperimen")
    print("berdasarkan ciri audio sederhana, bukan")
    print("identifikasi orang yang akurat.")


if __name__ == "__main__":
    main()
