import numpy as np

SAMPLE_RATE = 16000
FRAME_MS = 20
FRAME_SIZE = int(SAMPLE_RATE * FRAME_MS / 1000)

# Simulasi audio: 0,5 detik hening lalu 0,5 detik suara
silence = np.zeros(8000, dtype=np.float32)
voice = 0.2 * np.sin(2 * np.pi * 200 * np.arange(8000) / SAMPLE_RATE)
audio = np.concatenate([silence, voice]).astype(np.float32)

print("Pengujian deteksi aktivitas suara VoxTex")
print("Ukuran frame:", FRAME_SIZE, "sampel")

for i in range(0, len(audio), FRAME_SIZE):
    frame = audio[i:i + FRAME_SIZE]
    rms = np.sqrt(np.mean(frame ** 2))
    status = "SUARA TERDETEKSI" if rms > 0.02 else "HENING"
    print(f"{i / SAMPLE_RATE:.2f}s | RMS: {rms:.4f} | {status}")
