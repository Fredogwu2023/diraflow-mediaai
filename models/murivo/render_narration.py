
import argparse
import importlib.util
import json
import sys
import traceback
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MURIVO_DIR = Path(__file__).resolve().parent
MODEL_DIR = MURIVO_DIR / "swahili"
CHECKPOINT = MODEL_DIR / "murivo_tts_octa.pt"

SUPPORTED_LANGUAGES = {
    "yoruba",
    "hausa",
    "igbo",
    "swahili",
    "twi",
    "luganda",
    "fulfulde",
    "luo",
    "english",
}


def load_synthesizer(language):
    if language not in SUPPORTED_LANGUAGES:
        raise ValueError(
            f"Language '{language}' is not available in the shared Murivo model."
        )

    if not CHECKPOINT.is_file():
        raise FileNotFoundError(f"Murivo checkpoint not found: {CHECKPOINT}")

    sys.path.insert(0, str(MODEL_DIR))

    infer_path = MODEL_DIR / "infer.py"
    spec = importlib.util.spec_from_file_location(
        "murivo_shared_infer",
        infer_path,
    )

    if spec is None or spec.loader is None:
        raise ImportError(f"Could not load Murivo inference module: {infer_path}")

    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    synthesizer = module.MurivoSynthesizer(
        checkpoint_path=str(CHECKPOINT),
        language=language,
        device="cuda" if module.torch.cuda.is_available() else "cpu",
    )

    return synthesizer


def generate(input_path, output_dir):
    with open(input_path, "r", encoding="utf-8-sig") as file:
        payload = json.load(file)

    language = str(payload.get("language", "")).lower()
    speaker = payload.get("speaker", 0)

    default_speed = 0.75 if language in {"yoruba", "hausa", "igbo"} else 1.0
    speed = payload.get("speechSpeed", default_speed)

    if not isinstance(speaker, int) or isinstance(speaker, bool) or speaker < 0:
        raise ValueError("Speaker must be a non-negative whole number.")

    if not isinstance(speed, (int, float)) or isinstance(speed, bool):
        raise ValueError("Speech speed must be numeric.")

    if not 0 < speed <= 2:
        raise ValueError("Speech speed must be greater than 0 and no more than 2.")

    scenes = payload.get("scenes", [])
    if not isinstance(scenes, list):
        raise ValueError("Scenes must be a list.")

    output_dir.mkdir(parents=True, exist_ok=True)

    narrated_scenes = [
        scene for scene in scenes
        if isinstance(scene, dict)
        and isinstance(scene.get("narration"), str)
        and scene["narration"].strip()
    ]

    if not narrated_scenes:
        raise ValueError("No scenes contain narration text.")

    synthesizer = load_synthesizer(language)
    results = []

    for index, scene in enumerate(narrated_scenes, start=1):
        scene_number = scene.get("sceneIndex", index)

        if not isinstance(scene_number, int) or scene_number < 1:
            raise ValueError("Scene index must be a positive whole number.")

        output_path = output_dir / f"scene-{scene_number:04d}.wav"

        print(
            f"Generating narration for scene {scene_number} "
            f"({language}, speed={speed})",
            flush=True,
        )

        audio = synthesizer.synthesize(
            scene["narration"].strip(),
            speed=float(speed),
            speaker=speaker,
            seed=scene.get("seed"),
        )

        synthesizer.save_wav(
            audio,
            str(output_path),
            sample_rate=48000,
        )

        results.append({
            "sceneIndex": scene_number,
            "audioPath": str(output_path.resolve()),
            "sampleRate": 48000,
        })

    manifest = {
        "language": language,
        "speaker": speaker,
        "speechSpeed": speed,
        "scenes": results,
    }

    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(json.dumps(manifest, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser(
        description="Generate long-video scene narration using Murivo TTS."
    )
    parser.add_argument("--input", required=True)
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args()

    try:
        generate(
            Path(args.input).resolve(),
            Path(args.output_dir).resolve(),
        )
    except Exception:
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    main()
