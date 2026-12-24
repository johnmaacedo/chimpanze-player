# Chimpanze Player - ferramenta do motor RTX (TensorRT completo via vs-mlrt, mesmo caminho do SVP).
# Uso:
#   python rtx_tool.py check <dir>
#   python rtx_tool.py build <dir> <modelo> <pasta dos modelos> [pasta do motor]   (se o motor já existe, só mede de novo)
# A última linha impressa em stdout é sempre um JSON com o resultado.
import json
import os
import sys
import time
import traceback


def emit(obj):
    sys.stdout.write("\n" + json.dumps(obj) + "\n")
    sys.stdout.flush()


def gpu_busy():
    # Uso da placa por outros programas: com ela ocupada a medida de velocidade sai baixa.
    try:
        import subprocess
        out = []
        for _ in range(4):
            r = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits", "-i", "0"], capture_output=True, text=True, timeout=10, creationflags=0x08000000)
            out.append(int(r.stdout.strip().splitlines()[0]))
            time.sleep(0.4)
        return sorted(out)[1]
    except Exception:
        return -1


def main():
    cmd = sys.argv[1]
    base = sys.argv[2]
    import vapoursynth as vs
    core = vs.core
    if not hasattr(core, "trt"):
        core.std.LoadPlugin(path=os.path.join(base, "vstrt.dll"))
    ver = core.trt.Version()
    info = {"tensorrt_version": int(ver.get("tensorrt_version", 0))}
    try:
        dev = core.trt.DeviceProperties(0)
        name = dev["name"]
        info["device"] = name.decode() if isinstance(name, bytes) else str(name)
    except Exception as e:
        info["device_error"] = str(e)
    if cmd == "check":
        emit({"ok": True, **info})
        return

    model_name = sys.argv[3]
    engines = sys.argv[5] if len(sys.argv) > 5 else os.path.join(base, "engines")
    if base not in sys.path:
        sys.path.insert(0, base)
    import vsmlrt
    vsmlrt.models_path = sys.argv[4]
    from fractions import Fraction

    backend = vsmlrt.Backend.TRT(
        fp16=True, output_format=1, device_id=0, num_streams=3, use_cuda_graph=True,
        static_shape=False, min_shapes=(64, 64), opt_shapes=(2560, 1080), max_shapes=(3440, 1440),
        engine_folder=engines,
    )
    model = getattr(vsmlrt.RIFEModel, model_name)

    def test_clip(w, h, length):
        # Textura em movimento: com cor chapada um motor defeituoso passaria no teste.
        import random
        rnd = random.Random(7)
        tex = core.std.BlankClip(width=160, height=96, format=vs.GRAY8, length=1)
        noise = [[rnd.randrange(20, 235) for _ in range(160)] for _ in range(96)]
        def paint(n, f):
            g = f.copy()
            p = g[0]
            for y in range(96):
                for x in range(160):
                    p[y, x] = noise[y][x]
            return g
        tex = core.std.ModifyFrame(tex, tex, paint)
        steps = [core.resize.Bicubic(tex, width=w, height=h, format=vs.RGBH, matrix_in_s="709", src_left=i, src_width=140, src_height=90) for i in range(16)]
        return core.std.AssumeFPS(core.std.Interleave(steps) * (length // 16 + 1), fpsnum=24000, fpsden=1001)[:length]

    def broken_frames(clip, total):
        # Quadro vazio vira U e V zerados (verde na tela).
        yuv = core.resize.Bicubic(clip, format=vs.YUV420P8, matrix_s="709")
        bad = 0
        for f in yuv[:total].frames(prefetch=8, backlog=16):
            h, w = f.height // 2, f.width // 2
            pts = [(h * i // 6, w * j // 6) for i in range(1, 6) for j in range(1, 6)]
            if any(f[1][p] == 0 and f[2][p] == 0 for p in pts):
                bad += 1
        return bad

    t0 = time.time()
    results = {}
    broken = 0
    # O TensorRT escolhe o caminho mais rápido cronometrando: com a placa ocupada ele escolhe mal.
    busy_build = gpu_busy()
    # Constrói (ou carrega) antes de olhar o uso da placa, senão ele contaria o próprio preparo.
    vsmlrt.RIFE(test_clip(1920, 1080, 8), multi=Fraction(5), model=model, backend=backend, video_player=True, _implementation=2).get_frame(1)
    build = round(time.time() - t0, 1)
    time.sleep(1.5)
    busy = gpu_busy()
    for (w, h) in ((1920, 1080), (2560, 1080), (3440, 1440)):
        n = 150
        rounds = 3
        src = test_clip(w, h, rounds * n // 5 + 12)
        out = vsmlrt.RIFE(src, multi=Fraction(5), model=model, backend=backend, video_player=True, _implementation=2)
        out.get_frame(1)  # constrói/carrega o motor
        best = 0
        for k in range(rounds):
            # Trecho novo a cada volta: repetir o mesmo leria quadros prontos da memória.
            first = 5 + k * n
            t = time.time()
            # Pede vários quadros em paralelo, como o player faz. 4 de cada 5 são criados pela IA.
            for _ in out[first:first + n].frames(prefetch=8, backlog=16):
                pass
            best = max(best, n * 0.8 / max(time.time() - t, 1e-3))
        results[f"{w}x{h}"] = round(best, 1)
        broken += broken_frames(out[5:], 40)
    if broken:
        emit({"ok": False, "error": "A IA entregou %d quadros vazios no teste." % broken, "fps": results, **info})
        return
    emit({"ok": True, "model": model_name, "fp16": True, "build_seconds": build, "busy_build": busy_build, "busy": busy, "fps": results, **info})


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        emit({"ok": False, "error": str(e), "trace": traceback.format_exc()[-2000:]})
        sys.exit(1)
