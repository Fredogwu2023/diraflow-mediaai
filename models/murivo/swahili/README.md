---
language:
  - sw
  - ha
  - yo
  - ig
  - lg
  - ff
  - luo
  - tw
pipeline_tag: text-to-speech
tags:
  - text-to-speech
  - audio
  - dit
  - flow-matching
  - 48khz
  - murivo
  - pytorch
  - onnx
  - speech-synthesis
  - pan-african
datasets:
  - google/WaxalNLP
  - google/fleurs
  - naijavoices/naijavoices-dataset
  - Hidi-agili/yoruba_tts_dataset
  - multilingual-tts/open-bible
license: apache-2.0
inference: false
---

<p align="center">
  <img src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/murivo-banner.jpg" alt="Murivo-TTS Octa Banner" width="100%">
</p>

# Murivo-TTS Octa 21M (48 kHz Pan-African Flow-Matching DiT)
### Lightweight Multilingual Text-to-Speech Engine for 8 African Languages

**Murivo-TTS Octa** is an ultra-lightweight, 100% offline multilingual text-to-speech engine covering **8 major African languages**: **Swahili, Hausa, Yorùbá, Igbo, Luganda, Fulfulde / Fula, Luo, and Twi**. 

It combines a **~20.9M parameter Flow-Matching Diffusion Transformer (DiT)** acoustic backbone with the **VoxCPM2 48 kHz Causal AudioVAE neural vocoder** to synthesize native 48,000 Hz studio audio at **over 13× to 21× faster than real time** on standard GPUs.

* **PyTorch Model File:** `murivo_tts_octa.pt` (~40.0 MB, FP16)
* **Edge / Mobile Model File:** `murivo_tts_octa_int8.onnx` (~15.5 MB, INT8 Dynamic Quantization)
* **Sampling Rate:** 48,000 Hz (VoxCPM2 Continuous AudioVAE)
* **Architecture:** 8-Layer Flow-Matching Diffusion Transformer with RoPE Aligner
* **Languages Supported (8):** Swahili (`sw`), Hausa (`ha`), Yorùbá (`yo`), Igbo (`ig`), Luganda (`lg`), Fulfulde (`ff`), Luo (`luo`), Twi (`tw`)

---

## 🔬 Training Pipeline & Alignment Methodology

Murivo-TTS Octa was trained as a unified multilingual acoustic model, warm-started from a pre-trained English 21M DiT backbone (`samuelolubukun/murivo-tts-21m-english`):

- **Acoustic Ingestion:** Curated multi-source datasets covering Google's WaxalNLP broadcast corpus, NaijaVoices, dedicated studio Yorùbá, and OpenBible narration.
- **Stratified Multilingual Batching:** Dedicated speaker and language conditioning slots (`spk=0..9`) to ensure zero cross-speaker timbre bleed between tonal and non-tonal language families.
- **Adaptive Duration Head:** Minimum 4-frame (160ms) floor on isolated grammatical particles (`a`, `o`, `ń`, `è`) alongside a multi-syllabic floor ($\ge 0.95$ frames/phoneme) for long compound agglutinative words.
- **Boundary & Noise Conditioning:** DeepFilterNet 3 neural isolation with 25ms raised-cosine (Hanning) zero-crossing fades and uniform 0.95 peak leveling.

---

## 🎧 Audio Showcase Part 1: Unified Sentence Across All 8 Languages

Listen to native 48 kHz syntheses of a single unified concept sentence:  
> *"Every new day gives us an opportunity to learn something good and make our future brighter."*

| Language | Native Audio Player | Translated Sentence | Language | Native Audio Player | Translated Sentence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Swahili** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_swahili.wav"></audio> | *Kila siku mpya inatupa fursa ya kujifunza kitu kizuri na kufanya siku zijazo ziwe angavu zaidi.* | **Hausa** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_hausa.wav"></audio> | *Kowace sabuwar rana tana ba mu damar koyan wani abu mai kyau domin inganta gobenmu.* |
| **Yorùbá** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_yoruba.wav"></audio> | *Ọjọ́ tuntun kọ̀ọ̀kan ń fún wa ní àǹfààní láti kọ́ ohun rere àti láti mú ọjọ́ ọ̀la wa mọ́lẹ̀.* | **Igbo** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_igbo.wav"></audio> | *Ụbọchị ọhụrụ ọ bụla na-enye anyị ohere ịmụta ezi ihe na ime ka ọdịnihu anyị chapụkwuo anya.* |
| **Luganda** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_luganda.wav"></audio> | *Buli lunaku olupya lutuwa emikisa gy'okuyiga ebintu ebirungi n'okulongoosa ebiseera byaffe eby'omu maaso.* | **Fulfulde** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_fulfulde.wav"></audio> | *Ñalawma keso fuu heɓan en fartaŋŋe ekkitingol ko wooɗi ngam moƴƴingol janngo meeɗen.* |
| **Luo** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_luo.wav"></audio> | *Kiny ka kiny miyowa thuolo mar puonjore gimoro maber mondo ngimawa mar kiny obed maber ahinya.* | **Twi** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part1/unified_twi.wav"></audio> | *Da biara foforo ma yɛn kwan sɛ yɛbɛsua biribi pa na ama yɛn daakye ayɛ kɛse.* |

---

## 🔬 Audio Showcase Part 2: Ground-Truth Dataset Audio vs. Murivo-TTS Octa Synthesis

Side-by-side comparison of authentic training dataset ground-truth recordings against Murivo-TTS Octa syntheses of the exact same transcripts:

| Language | Dataset Ground-Truth Reference Audio | Murivo-TTS Octa Synthesized Audio (48 kHz) | Exact Transcript |
| :--- | :--- | :--- | :--- |
| **Swahili** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/swahili_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/swahili_2_polish_v4_synthesized.wav"></audio> | *Moja ya tatu ya sitini ni ishirini,au theluthi ya sitini ni ishirini.* |
| **Hausa** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/hausa_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/hausa_2_polish_v4_synthesized.wav"></audio> | *Za a samu kadawar iska kadan-kadan.* |
| **Yorùbá** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/yoruba_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/yoruba_2_polish_v4_synthesized.wav"></audio> | *Àkàrà àti bọ́tà jẹ́ ọlọ́rọ̀ ènìyàn oúnjẹ.* |
| **Igbo** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/igbo_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/igbo_2_polish_v4_synthesized.wav"></audio> | *otu gbakwunyere abụọ bu atọ* |
| **Luganda** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/luganda_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/luganda_2_polish_v4_synthesized.wav"></audio> | *Olunaku Olusooka mu mwaka abantu abasinga baluyingirira mu masinzizo.* |
| **Fulfulde** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/fulfulde_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/fulfulde_2_polish_v4_synthesized.wav"></audio> | *Korwal ngal goobu cooyo ; ɓernde, nde goobu haako ina nataa e dow korwal ngal.* |
| **Luo** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/luo_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/luo_2_polish_v4_synthesized.wav"></audio> | *Od bura maduong mar piny kenya yudoree  e boma mane? Od bura maduong mar piny kenya yudore e boma ma nairobi.* |
| **Twi** | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/twi_1_reference_ground_truth.wav"></audio> | <audio controls src="https://huggingface.co/samuelolubukun/murivo-tts-octa-21m/resolve/main/part2/twi_2_polish_v4_synthesized.wav"></audio> | *Wɔwo wo Yawoada a, wɔfrɛ wo Yaw.* |

---

## 🏆 Official Benchmark Evaluations

Evaluated against frozen **Meta MMS-1B-all ASR** (`facebook/mms-1b-all`) on unseen test sentences from **Google FLEURS** (`ha_ng`, `yo_ng`, `ig_ng`, `sw_ke`, `lg_ug`, `ff_sn`, `luo_ke`) and holdout WaxalNLP test splits:

| Language | Test Split | Strict Phonetic Accuracy (100 - CER) | Toneless Phonetic Accuracy | Word Accuracy (100 - WER) | Human Reference Audio Accuracy | Inference Speed |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Swahili** (`sw_ke`) | FLEURS test | **95.1%** | **95.1%** | **79.6%** | 87.7% | **18.3× real-time** |
| **Luo** (`luo_ke`) | FLEURS test | **92.8%** | **92.8%** | **65.5%** | 75.6% | **17.0× real-time** |
| **Fulfulde** (`ff_sn`) | FLEURS test | **89.2%** | **89.2%** | **58.5%** *(Beats Human)* | 54.6% | **20.6× real-time** |
| **Hausa** (`ha_ng`) | FLEURS test | **88.2%** | **88.5%** | **51.6%** | 76.8% | **16.7× real-time** |
| **Luganda** (`lg_ug`) | FLEURS test | **87.4%** | **87.4%** | **43.8%** | 56.0% | **18.0× real-time** |
| **Igbo** (`ig_ng`) | FLEURS test | **83.3%** | **83.4%** | **49.8%** | 61.1% | **19.6× real-time** |
| **Twi** (`twi_tts`) | Waxal holdout | **82.6%** | **82.6%** | **37.2%** | 50.9% | **12.9× real-time** |
| **Yorùbá** (`yo_ng`) | FLEURS test | **62.1%** *(81.0% toneless)* | **81.0%** | **18.5%** | 79.4% (44.2% word) | **17.0× real-time** |

*Note on Yorùbá Metrics: Yorùbá strict character accuracy (62.1%) is penalized heavily by Meta MMS ASR due to extreme sensitivity to acute/grave tone diacritics (human FLEURS Yorùbá recordings scored only 44.2% word accuracy under MMS). Stripping combining tone marks reveals an **81.0% base phonetic accuracy**, confirming that underlying vowels, consonants, and vocabulary are synthesized cleanly.*

---

## ⚡ Quickstart Guide

### 1. Requirements
Install the minimal dependencies (standard Python, zero system dependencies):
```bash
pip install torch soundfile numpy onnxruntime
```

### 2. Python API (PyTorch FP16)
```python
from infer import MurivoSynthesizer

# Initialize synthesizer for any of the 8 languages:
# 'swahili', 'hausa', 'yoruba', 'igbo', 'luganda', 'fulfulde', 'luo', 'twi'
synth = MurivoSynthesizer(language="swahili", device="cuda")  # or device="cpu"

# Synthesize 48 kHz studio audio waveform
audio = synth.synthesize(
    text="Kila siku mpya inatupa fursa ya kujifunza kitu kizuri.",
    steps=24,
    speed=1.0
)

# Save to disk
import soundfile as sf
sf.write("output_swahili.wav", audio, 48000)
```

---

## 👥 Built-in Multi-Speaker Support (41 Pretrained Voices)

Murivo-TTS Octa features **41 distinct, individually trained speaker embedding vectors** directly inside its acoustic model parameter table (`spk_emb.weight`, 384 dimensions). This allows seamless multi-speaker voice synthesis without fine-tuning, voice cloning lag, or adapter overhead.

### Speaker Catalog Structure:
1. **Default Language Anchors (`0..7`):** Primary native voices for Hausa (`0`), Yorùbá (`1`), Igbo (`2`), Swahili (`3`), Twi (`4`), Luganda (`5`), Fulfulde (`6`), Luo (`7`).
2. **Generic Multi-Speaker Slots (`8..23`):** Alternate gendered voice timbres (`F1..F4`, `Female 1..Female 4`, `M1..M4`, `Male 1..Male 4`).
3. **Dedicated FLEURS Native Speakers (`24..40`):** Authentic human FLEURS benchmark speaker profiles:
   - `swahili_fleurs_spk0`, `swahili_fleurs_spk1`
   - `hausa_fleurs_spk0`, `hausa_fleurs_spk1`
   - `yoruba_fleurs_spk0`, `yoruba_fleurs_spk1`
   - `igbo_fleurs_spk0`, `igbo_fleurs_spk1`
   - `luo_fleurs_spk0`, `luo_fleurs_spk1`
   - `fulfulde_fleurs_spk0`, `fulfulde_fleurs_spk1`
   - `luganda_fleurs_spk0`, `luganda_fleurs_spk1`, `luganda_fleurs_spk2`
   - `english_fleurs_spk0`, `english_fleurs_spk1`

### How to Use Multi-Speaker Conditioning:
You can pass either the **speaker name string** or its **integer index** (`0..40`) directly into `synth.synthesize()`:

```python
from infer import MurivoSynthesizer
import soundfile as sf

synth = MurivoSynthesizer(language="yoruba", device="cuda")

# 1. Using a dedicated native FLEURS speaker profile:
audio_yo = synth.synthesize(
    text="Inú mi dùn láti pàdé yín lónìí.",
    speaker="yoruba_fleurs_spk1",  # or index 40
    steps=20
)
sf.write("yoruba_spk1.wav", audio_yo, 48000)

# 2. Using an alternate gendered timbre (e.g. Swahili with Female 1 or M1):
synth_sw = MurivoSynthesizer(language="swahili", device="cuda")
audio_sw = synth_sw.synthesize(
    text="Habari za asubuhi, karibu sana.",
    speaker="Female 1",  # or "swahili_fleurs_spk1", "M1", etc.
    steps=20
)
sf.write("swahili_female1.wav", audio_sw, 48000)
```

### 3. Edge / Mobile Deployment (ONNX Runtime INT8)
The 15.5 MB quantized ONNX model (`murivo_tts_octa_int8.onnx`) can be run in Python, C++, Rust, Node.js, or mobile apps:

```python
import onnxruntime as ort

session = ort.InferenceSession("murivo_tts_octa_int8.onnx")
```

> **Note on Vocoder:** The engine decodes speech using the VoxCPM2 48 kHz causal AudioVAE. On first run, `infer.py` will automatically cache `audiovae.pth` from Hugging Face (`openbmb/VoxCPM2`) if it is not already in your directory.

---

## 📜 Attributions & Acknowledgments

* **Trained & Created by:** [Samuel Olubukun](https://huggingface.co/samuelolubukun)
* **Acoustic Backbone Architecture:** Builds upon the lightweight flow-matching DiT architecture introduced by [Rápido TTS](https://github.com/anurag12-webster/rapido-tts).
* **Neural Vocoder:** Built upon the 48 kHz causal **VoxCPM2 AudioVAE** developed by the [OpenBMB Team](https://huggingface.co/openbmb/VoxCPM2).
* **Dataset Communities:**
  * Special thanks to **[Google WaxalNLP](https://huggingface.co/datasets/google/WaxalNLP)** and the FLEURS speech initiative.
  * Special thanks to the **[NaijaVoices Dataset](https://huggingface.co/datasets/naijavoices/naijavoices-dataset)**.
  * Special thanks to the **[OpenBible Multilingual TTS](https://huggingface.co/datasets/multilingual-tts/open-bible)** initiative.

---

## 📖 Citations

If you use Murivo-TTS Octa in your research or applications, please cite:

```bibtex
@misc{murivo_octa_2026,
  title        = {Murivo-TTS Octa: 21M Parameter Pan-African 48 kHz Flow-Matching Text-to-Speech across 8 Languages},
  author       = {Olubukun, Samuel},
  year         = {2026},
  howpublished = {\url{https://huggingface.co/samuelolubukun/murivo-tts-octa-21m}}
}
```

---

## 📄 License
This model and its accompanying code are released under the **Apache 2.0 License**.

