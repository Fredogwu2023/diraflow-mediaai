"""
infer.py - Standalone High-Fidelity 48 kHz Inference for Murivo TTS (English, Yorùbá, Hausa, Igbo).

100% Self-Contained:
  - ZERO external repository clones.
  - Pure PyTorch + SoundFile.
  - Embedded DiT Flow Matching + MMS/Char Aligner + Nigerian Boko/Tone Frontend + Offline English CMU IPA G2P.
  - Embedded 48 kHz VoxCPM2 AudioVAE Decoder.

Usage CLI:
    python infer.py --lang english --text "Artificial intelligence empowers global creators." --out output_en.wav
    python infer.py --lang yoruba  --text "Ẹ kú àárọ̀ o! Báwo ni gbogbo nǹkan ṣe ń lọ?" --out output_yo.wav
    python infer.py --lang hausa   --text "Sannu, barka da yamma! Yaya aiki da kuma iyali?" --out output_hausa.wav
    python infer.py --lang igbo    --text "Kedu ka ị mere taa? Daalụ rinne maka enyemaka gị." --out output_ig.wav

Usage Python API:
    from infer import MurivoTTS

    tts = MurivoTTS(lang="english")
    wav = tts.synthesize("Welcome! High-fidelity speech synthesis running 100% locally.", guidance=1.8)
    tts.save_wav(wav, "output.wav")
"""

import os
import sys
import math
import time
import json
import re
import unicodedata
import argparse
import warnings
from dataclasses import dataclass, field
from typing import List, Optional, Union, Dict, Any

warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", category=UserWarning)

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.nn.utils import weight_norm

try:
    import soundfile as sf
except ImportError:
    sf = None
import wave

# ==============================================================================
# 1. NIGERIAN FRONTEND & ORTHOGRAPHY NORMALIZATION
# ==============================================================================

PUNCT = ".,?!;:-'\""
LATIN_BASE = "abcdefghijklmnopqrstuvwxyz"

COMBINING_GRAVE = "\u0300"
COMBINING_ACUTE = "\u0301"
COMBINING_MACRON = "\u0304"
COMBINING_DOT_BELOW = "\u0323"
COMBINING_TONES = COMBINING_GRAVE + COMBINING_ACUTE + COMBINING_MACRON + COMBINING_DOT_BELOW

HAUSA_LETTERS = LATIN_BASE + "ɓɗƙƴ'"
HAUSA_VOCAB = ["<pad>", "<unk>", " "] + sorted(list(set(HAUSA_LETTERS + PUNCT)))

YORUBA_SPECIAL = "ẹọṣáàéèíìóòúùḿńǹ" + COMBINING_TONES
YORUBA_LETTERS = LATIN_BASE + YORUBA_SPECIAL
YORUBA_VOCAB = ["<pad>", "<unk>", " "] + sorted(list(set(YORUBA_LETTERS + PUNCT)))

IGBO_SPECIAL = "ịọụṅñáàéèíìóòúùḿńǹ" + COMBINING_TONES
IGBO_LETTERS = LATIN_BASE + IGBO_SPECIAL
IGBO_VOCAB = ["<pad>", "<unk>", " "] + sorted(list(set(IGBO_LETTERS + PUNCT)))

HAUSA_NUMS = {
    0: "sifili", 1: "ɗaya", 2: "biyu", 3: "uku", 4: "huɗu", 5: "biyar",
    6: "shida", 7: "bakwai", 8: "takwas", 9: "tara", 10: "goma",
    11: "goma sha ɗaya", 12: "goma sha biyu", 13: "goma sha uku", 14: "goma sha huɗu",
    15: "goma sha biyar", 16: "goma sha shida", 17: "goma sha bakwai", 18: "goma sha takwas",
    19: "goma sha tara", 20: "ashirin", 30: "talatin", 40: "arba'in", 50: "hamsin",
    60: "sittin", 70: "saba'in", 80: "tamanin", 90: "tasa'in", 100: "ɗari"
}

def hausa_int_to_words(n: int) -> str:
    if n in HAUSA_NUMS:
        return HAUSA_NUMS[n]
    if n < 100:
        tens = (n // 10) * 10
        rem = n % 10
        return f"{HAUSA_NUMS.get(tens, str(tens))} da {HAUSA_NUMS.get(rem, str(rem))}"
    if n < 1000:
        h = n // 100
        rem = n % 100
        h_str = f"ɗari {hausa_int_to_words(h)}" if h > 1 else "ɗari"
        return f"{h_str} da {hausa_int_to_words(rem)}" if rem > 0 else h_str
    return str(n)


class NigerianFrontend:
    """Canonical Orthographic Normalizer & Tokenizer for Nigerian Languages."""
    def __init__(self, vocab: List[str], lang: str = "hausa"):
        self.vocab = list(vocab)
        self.lang = lang.lower()
        self.stoi = {ch: i for i, ch in enumerate(self.vocab)}

    def normalize(self, text: str) -> str:
        if not text:
            return ""

        if self.lang == "hausa":
            t = re.sub(r"\s*=\s*", " ", text)
            t = re.sub(r"(\w+)=(\w+)", r"\1 \2", t)
            t = unicodedata.normalize("NFD", t.strip())
            filtered = [ch for ch in t if unicodedata.category(ch) != "Mn"]
            t = "".join(filtered)
            t = unicodedata.normalize("NFC", t)
            t = re.sub(r"₦\s*(\d+)", lambda m: f"{hausa_int_to_words(int(m.group(1)))} naira", t)
            t = re.sub(r"\b(\d+)\b", lambda m: hausa_int_to_words(int(m.group(1))), t)
            t = t.replace("’y", "ƴ").replace("'y", "ƴ")
        elif self.lang == "yoruba":
            t = unicodedata.normalize("NFC", text.strip())
            yoruba_tone_map = str.maketrans({
                "á": "a", "à": "a", "é": "e", "è": "e", "í": "i", "ì": "i",
                "ó": "o", "ò": "o", "ú": "u", "ù": "u",
                "\u0300": "", "\u0301": "", "\u0304": "", "\u0302": "", "\u030c": ""
            })
            t = t.translate(yoruba_tone_map)
            t = re.sub(r"₦\s*(\d+)", lambda m: f"naira {m.group(1)}", t)
        elif self.lang == "igbo":
            t = unicodedata.normalize("NFC", text.strip())
            t = re.sub(r"₦\s*(\d+)", lambda m: f"naira {m.group(1)}", t)
        else:
            t = unicodedata.normalize("NFC", text.strip())

        t = t.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
        t = t.replace("–", "-").replace("—", "-").replace("…", "...")
        t = re.sub(r"\s+", " ", t)

        cleaned = "".join(ch.lower() if ch.lower() in self.stoi else " " for ch in t)
        return re.sub(r"\s+", " ", cleaned).strip()

    def encode(self, text: str) -> List[int]:
        normalized = self.normalize(text)
        return [self.stoi.get(ch, self.stoi["<unk>"]) for ch in normalized]


class EnglishPhoneticFrontend:
    """Deterministic English IPA Phonetic Frontend with Acronym & Vowel Normalization."""
    def __init__(self, vocab: List[str], dict_path: str = "cmu_ipa_dict.json"):
        self.vocab = list(vocab)
        self.stoi = {ch: i for i, ch in enumerate(self.vocab)}

        # Load 125,770-word offline dictionary if available
        self.cmu_dict: Dict[str, str] = {}
        search_paths = [
            dict_path,
            os.path.join(os.path.dirname(os.path.abspath(__file__)), dict_path),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "cmu_ipa_dict.json"),
            os.path.join(os.getcwd(), "cmu_ipa_dict.json"),
            os.path.join(os.getcwd(), "murivo_wazobia_showcase_audio", "cmu_ipa_dict.json"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "murivo_wazobia_showcase_audio", "cmu_ipa_dict.json"),
            os.path.join(os.getcwd(), "rapido_wazobia_showcase_audio", "cmu_ipa_dict.json"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "rapido_wazobia_showcase_audio", "cmu_ipa_dict.json"),
        ]
        resolved_dict = None
        for sp in search_paths:
            if sp and os.path.exists(sp):
                resolved_dict = sp
                break

        if resolved_dict:
            try:
                with open(resolved_dict, "r", encoding="utf-8") as f:
                    self.cmu_dict = json.load(f)
                print(f"📖 Loaded Offline English CMUDict: {len(self.cmu_dict)} words from {os.path.basename(resolved_dict)}")
            except Exception as e:
                print(f"⚠️ Could not load {resolved_dict}: {e}")
        else:
            print("⚠️ CMU IPA dictionary not found in search paths. Using fallback normalization.")

    def normalize(self, text: str) -> str:
        if not text:
            return ""
        t = unicodedata.normalize("NFC", text.strip())
        t = re.sub(r'http\S+|www\.\S+', '', t)
        t = re.sub(r'<[^>]+>', '', t)
        t = re.sub(r'[\[\]{}()<>\*#_~`^|\\]', ' ', t)
        t = t.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
        t = t.replace("–", "-").replace("—", "-").replace("…", "...")
        acronyms = {
            r"\bAI\b": "A. I.",
            r"\bGPU\b": "G. P. U.",
            r"\bGPUs\b": "G. P. Us",
            r"\bCPU\b": "C. P. U.",
            r"\bCPUs\b": "C. P. Us",
            r"\bAPI\b": "A. P. I.",
            r"\bAPIs\b": "A. P. Is",
            r"\bCEO\b": "C. E. O.",
            r"\bCTO\b": "C. T. O.",
            r"\bCFO\b": "C. F. O.",
            r"\bUSA\b": "U. S. A.",
            r"\bUK\b": "U. K.",
            r"\bTTS\b": "T. T. S.",
            r"\bLLM\b": "L. L. M.",
            r"\bLLMs\b": "L. L. Ms",
            r"\bTV\b": "T. V.",
        }
        for pat, rep in acronyms.items():
            t = re.sub(pat, rep, t)
        t = re.sub(r"\s+", " ", t).strip()
        if t and t[-1] not in ".?!":
            t += "."
        return t

    def word_to_ipa(self, word: str) -> str:
        clean = re.sub(r"[^a-zA-Z']", "", word).lower()
        if not clean:
            return word
        if clean in self.cmu_dict:
            return self.cmu_dict[clean]
        if clean.endswith("'s") and clean[:-2] in self.cmu_dict:
            return self.cmu_dict[clean[:-2]] + "z"
        if clean.endswith("s") and clean[:-1] in self.cmu_dict:
            return self.cmu_dict[clean[:-1]] + "s"
        return clean

    def phonemize(self, text: str) -> str:
        norm = self.normalize(text)
        if not norm:
            return ""

        # 1. First priority: eSpeak via phonemizer (matches training pipeline alignment)
        try:
            from phonemizer import phonemize as espeak_phonemize
            ph = espeak_phonemize(
                norm,
                language="en-us",
                backend="espeak",
                strip=True,
                preserve_punctuation=True,
                with_stress=True
            )
            # Comprehensive deterministic IPA mapping & canonicalization:
            # 1. Syllabic consonants (\u0329 / ̩)
            ph = ph.replace("n̩", "ən").replace("l̩", "əl").replace("m̩", "əm").replace("\u0329", "")
            # 2. Turned-a 'ɐ' -> 'ə', flap 'ɾ' -> 't', glottal stop 'ʔ' -> 't', lax vowels 'ᵻ' -> 'ɪ', 'ᵿ' -> 'ʊ'
            ipa_map = {
                "ᵻ": "ɪ", "ᵿ": "ʊ", "ɾ": "t", "ʔ": "t", "ɡ": "g", "ɐ": "ə",
                "(": "", ")": "", "—": "-", "–": "-"
            }
            for src, dst in ipa_map.items():
                ph = ph.replace(src, dst)

            ph_filtered = "".join(ch if ch in self.stoi else " " for ch in ph)
            ph_filtered = re.sub(r"\s+", " ", ph_filtered).strip()
            if ph_filtered:
                if ph_filtered[-1] not in ".?!":
                    ph_filtered += "."
                return ph_filtered
        except Exception:
            pass

        # 2. Second priority: offline 125,770-word CMUDict
        if self.cmu_dict:
            tokens = re.findall(r"\w+|[^\w\s]", norm)
            ph_tokens = []
            for tok in tokens:
                if re.match(r"^[a-zA-Z']+$", tok):
                    ph_tokens.append(self.word_to_ipa(tok))
                else:
                    ph_tokens.append(tok)
            result = " ".join(ph_tokens)
            result = re.sub(r"\s+([.,?!;:-])", r"\1", result)
            filtered = "".join(ch if ch in self.stoi else " " for ch in result)
            return re.sub(r"\s+", " ", filtered).strip()

        # 3. Fallback to direct character filtering
        filtered = "".join(ch.lower() if ch.lower() in self.stoi else " " for ch in norm)
        return re.sub(r"\s+", " ", filtered).strip()

    def encode(self, text: str) -> List[int]:
        ph = self.phonemize(text)
        return [self.stoi.get(ch, self.stoi["<unk>"]) for ch in ph]


# ==============================================================================
# 2. RÁPIDO DIT FLOW-MATCHING ACOUSTIC ARCHITECTURE (21M PARAMS)
# ==============================================================================

def rope(pos: torch.Tensor, dim: int):
    inv = 1.0 / (10000.0 ** (torch.arange(dim // 2, device=pos.device).float() / (dim // 2)))
    ang = pos[..., None].float() * inv
    ang = torch.cat([ang, ang], -1)
    return ang.cos(), ang.sin()

def apply_rope(x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor):
    a, b = x.chunk(2, -1)
    return x * cos + torch.cat([-b, a], -1) * sin

class SwiGLU(nn.Module):
    def __init__(self, d: int, mult: int = 4):
        super().__init__()
        hidden = int(d * mult * 2 / 3)
        self.w1 = nn.Linear(d, hidden, bias=False)
        self.w3 = nn.Linear(d, hidden, bias=False)
        self.w2 = nn.Linear(hidden, d, bias=False)

    def forward(self, x: torch.Tensor):
        return self.w2(F.silu(self.w1(x)) * self.w3(x))

class Attention(nn.Module):
    def __init__(self, d: int, heads: int):
        super().__init__()
        self.h, self.dh = heads, d // heads
        self.qkv = nn.Linear(d, 3 * d, bias=False)
        self.proj = nn.Linear(d, d, bias=False)

    def forward(self, x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor, mask: torch.Tensor):
        B, T, D = x.shape
        q, k, v = (t.view(B, T, self.h, self.dh).transpose(1, 2) for t in self.qkv(x).chunk(3, -1))
        q, k = apply_rope(q, cos, sin), apply_rope(k, cos, sin)
        x = F.scaled_dot_product_attention(q, k, v, attn_mask=mask[:, None, None, :])
        return self.proj(x.transpose(1, 2).reshape(B, T, D))

class ConvNeXtBlock(nn.Module):
    def __init__(self, d: int):
        super().__init__()
        self.dw = nn.Conv1d(d, d, 7, padding=3, groups=d)
        self.norm = nn.LayerNorm(d)
        self.pw1 = nn.Linear(d, 2 * d)
        self.pw2 = nn.Linear(2 * d, d)
        self.gamma = nn.Parameter(torch.ones(d))

    def forward(self, x: torch.Tensor, mask: torch.Tensor):
        res = x
        x = self.dw(x.transpose(1, 2) * mask[:, None].float()).transpose(1, 2)
        x = self.pw2(F.gelu(self.pw1(self.norm(x))))
        return (res + self.gamma * x) * mask[:, :, None]

class TextBlock(nn.Module):
    def __init__(self, d: int, heads: int):
        super().__init__()
        self.n1 = nn.LayerNorm(d)
        self.attn = Attention(d, heads)
        self.n2 = nn.LayerNorm(d)
        self.ff = SwiGLU(d, 4)

    def forward(self, x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor, mask: torch.Tensor):
        x = x + self.attn(self.n1(x), cos, sin, mask)
        return x + self.ff(self.n2(x)) * mask[:, :, None]

class TextEncoder(nn.Module):
    def __init__(self, n_vocab: int, d: int, n_conv: int, n_attn: int, heads: int):
        super().__init__()
        self.dh = d // heads
        self.emb = nn.Embedding(n_vocab, d, padding_idx=0)
        self.conv = nn.ModuleList(ConvNeXtBlock(d) for _ in range(n_conv))
        self.attn = nn.ModuleList(TextBlock(d, heads) for _ in range(n_attn))
        self.norm = nn.LayerNorm(d)

    def forward(self, ids: torch.Tensor, mask: torch.Tensor):
        x = self.emb(ids)
        for block in self.conv:
            x = block(x, mask)
        cos, sin = rope(torch.arange(ids.shape[1], device=ids.device), self.dh)
        for block in self.attn:
            x = block(x, cos, sin, mask)
        return self.norm(x)

def masked_group_norm(x: torch.Tensor, norm: nn.GroupNorm, m: torch.Tensor):
    count = m.sum((1, 2), keepdim=True) * x.shape[1]
    mean = (x * m).sum((1, 2), keepdim=True) / count
    var = (((x - mean) * m) ** 2).sum((1, 2), keepdim=True) / count
    return (x - mean) / torch.sqrt(var + norm.eps) * norm.weight[None, :, None] + norm.bias[None, :, None]

class Duration(nn.Module):
    def __init__(self, d: int, hidden: int):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv1d(d, hidden, 3, padding=1), nn.SiLU(), nn.GroupNorm(1, hidden), nn.Identity(),
            nn.Conv1d(hidden, hidden, 3, padding=1), nn.SiLU(), nn.GroupNorm(1, hidden))
        self.out = nn.Linear(hidden, 1)

    def forward(self, h: torch.Tensor, mask: torch.Tensor):
        m = mask[:, None].float()
        x = masked_group_norm(F.silu(self.net[0](h.transpose(1, 2) * m)), self.net[2], m) * m
        x = masked_group_norm(F.silu(self.net[4](x)), self.net[6], m)
        log_d = self.out(x.transpose(1, 2)).squeeze(-1).masked_fill(~mask, 0.0)
        return torch.expm1(log_d.clamp(max=6.0)).clamp(min=1e-3) * mask.float()

class Aligner(nn.Module):
    def __init__(self, d: int, heads: int, pos_scale: float, lookback: int, lookahead: int, letter_pos: bool):
        super().__init__()
        self.h, self.dh = heads, d // heads
        self.pos_scale, self.lookback, self.lookahead, self.letter_pos = pos_scale, lookback, lookahead, letter_pos
        self.q, self.k, self.v, self.o = (nn.Linear(d, d, bias=False) for _ in range(4))
        self.frame_q = nn.Parameter(torch.zeros(1, 1, d))
        self.log_sigma = nn.Parameter(torch.zeros(heads))
        self.bias_w = nn.Parameter(torch.zeros(heads))
        self.log_temp = nn.Parameter(torch.zeros(()))

    def forward(self, h, cw, cp, fw, fp, mask, n_words):
        B, L, D = h.shape
        T = fw.shape[1]
        if self.letter_pos:
            c, f = cw.clamp(min=0), fw.clamp(min=0)
            wlen = torch.zeros(B, n_words, device=h.device).scatter_add_(1, c, (cw >= 0).float()).clamp(min=1.0)
            woff = wlen.cumsum(-1) - wlen
            cg = woff.gather(1, c) + cp.float() * wlen.gather(1, c)
            fg = woff.gather(1, f) + fp.float() * wlen.gather(1, f)
        else:
            cg, fg = cw.clamp(min=0).float() + cp, fw.float() + fp
        q = self.q(self.frame_q.expand(B, T, D)).view(B, T, self.h, self.dh).transpose(1, 2)
        k = self.k(h).view(B, L, self.h, self.dh).transpose(1, 2)
        v = self.v(h).view(B, L, self.h, self.dh).transpose(1, 2)
        q = apply_rope(q, *(t[:, None] for t in rope(fg * self.pos_scale, self.dh)))
        k = apply_rope(k, *(t[:, None] for t in rope(cg * self.pos_scale, self.dh)))
        logits = (q @ k.transpose(-2, -1)) / math.sqrt(self.dh) * self.log_temp.exp()
        sig2 = (self.log_sigma.exp() ** 2).view(1, self.h, 1, 1)
        dist2 = ((fg[:, :, None] - cg[:, None, :]) ** 2)[:, None]
        logits = logits - self.bias_w.view(1, self.h, 1, 1) * dist2 / (2 * sig2)
        rel = cw[:, None, :] - fw[:, :, None]
        allow = (rel >= -self.lookback) & (rel <= self.lookahead) & mask[:, None, :] & (cw[:, None, :] >= 0)
        attn = logits.masked_fill(~allow[:, None], -1e4).softmax(-1) * allow[:, None]
        return self.o((attn @ v).transpose(1, 2).reshape(B, T, D))

class DiTBlock(nn.Module):
    def __init__(self, d: int, heads: int, ff_mult: int, shared: bool):
        super().__init__()
        self.n1 = nn.LayerNorm(d, elementwise_affine=False, eps=1e-6)
        self.n2 = nn.LayerNorm(d, elementwise_affine=False, eps=1e-6)
        self.attn, self.ff = Attention(d, heads), SwiGLU(d, ff_mult)
        if shared:
            self.ada_offset = nn.Parameter(torch.zeros(6, d))
        else:
            self.ada = nn.Sequential(nn.SiLU(), nn.Linear(d, 6 * d))

    def forward(self, x, c, cos, sin, mask):
        p = (c + self.ada_offset[None]).unbind(1) if hasattr(self, "ada_offset") else self.ada(c).chunk(6, -1)
        sa, ga, aa, sf, gf, af = (t.unsqueeze(1) for t in p)
        x = x + aa * self.attn(self.n1(x) * (1 + ga) + sa, cos, sin, mask)
        return x + af * self.ff(self.n2(x) * (1 + gf) + sf)

class TimestepEmbed(nn.Module):
    def __init__(self, d: int, freq: int = 256):
        super().__init__()
        self.freq = freq
        self.mlp = nn.Sequential(nn.Linear(freq, d), nn.SiLU(), nn.Linear(d, d))

    def forward(self, t: torch.Tensor):
        half = self.freq // 2
        a = t[:, None] * 1000.0 * torch.exp(-math.log(10000) * torch.arange(half, device=t.device) / half)[None]
        return self.mlp(torch.cat([a.cos(), a.sin()], -1))

class Acoustic(nn.Module):
    def __init__(self, cfg: dict, vocab: list, shared: bool):
        super().__init__()
        d, heads = cfg["d"], cfg["n_heads"]
        self.d, self.dh, self.latent_dim, self.shared = d, d // heads, cfg.get("latent_dim", 64), shared
        self.vocab = list(vocab)
        self.stoi = {ch: i for i, ch in enumerate(self.vocab)}
        self.text = TextEncoder(len(vocab), d, cfg.get("text_conv", 4), cfg.get("text_attn", 1), heads)
        self.chardur = Duration(d, cfg.get("dur_hidden", 256))
        self.aligner = Aligner(d, cfg.get("align_heads", 4), cfg.get("pos_scale", 24.0), cfg.get("lookback", 1),
                               cfg.get("lookahead", 1), bool(cfg.get("letter_pos", False)))
        self.in_proj = nn.Linear(self.latent_dim, d)
        self.t_embed = TimestepEmbed(d)
        if shared:
            self.ada_shared = nn.Sequential(nn.SiLU(), nn.Linear(d, 6 * d))
        self.blocks = nn.ModuleList(DiTBlock(d, heads, cfg.get("ff_mult", 4), shared) for _ in range(cfg["n_layers"]))
        self.norm_out = nn.LayerNorm(d, elementwise_affine=False, eps=1e-6)
        self.ada_out = nn.Sequential(nn.SiLU(), nn.Linear(d, 2 * d))
        self.out_proj = nn.Linear(d, self.latent_dim)

    def backbone(self, x, cond, t, mask, cos, sin):
        c = self.t_embed(t)
        bc = self.ada_shared(c).view(-1, 6, self.d) if self.shared else c
        x = self.in_proj(x) + cond
        for block in self.blocks:
            x = block(x, bc, cos, sin, mask)
        s, g = self.ada_out(c).chunk(2, -1)
        return self.out_proj(self.norm_out(x) * (1 + g.unsqueeze(1)) + s.unsqueeze(1))

    def text_stage(self, ids, mask):
        h = self.text(ids, mask)
        return h, self.chardur(h, mask)

def word_layout(text: str):
    starts = [i for i, ch in enumerate(text) if ch != " " and (i == 0 or text[i - 1] == " ")] or [0]
    bounds = [0] + starts[1:] + [len(text)]
    cw, wstart = [], []
    for w, (a, b) in enumerate(zip(bounds[:-1], bounds[1:])):
        cw += [w] * (b - a)
        wstart += [a] * (b - a)
    return cw, wstart

def frame_layout(counts: torch.Tensor):
    fw = torch.repeat_interleave(torch.arange(len(counts)), counts)
    start = (counts.cumsum(0) - counts)[fw]
    fp = ((torch.arange(len(fw)) - start).double() / counts[fw].double()).float()
    return fw, fp

def word_layout_from_ids(ids: torch.Tensor, stoi: dict):
    space = stoi[" "]
    row = ids[0].tolist()
    text = "".join(" " if i == space else "x" for i in row)
    cw, ws = word_layout(text)
    return torch.tensor([cw], device=ids.device), torch.tensor([ws], device=ids.device)

class MurivoModel(nn.Module):
    def __init__(self, cfg: dict, vocab: list, n_spk: int = 1, lang_order: Optional[List[str]] = None, spk_order: Optional[List[str]] = None):
        super().__init__()
        self.cfg = cfg
        self.net = Acoustic(cfg, vocab, cfg.get("shared_ada", True))
        self.lang_order = list(lang_order) if lang_order else ["english"]
        self.spk_order = list(spk_order) if spk_order else [f"spk_{i}" for i in range(n_spk)]
        self.lang2idx = {l: i for i, l in enumerate(self.lang_order)}
        self.spk2idx = {s: i for i, s in enumerate(self.spk_order)}
        
        d = cfg["d"]
        n_langs = max(1, len(self.lang_order))
        n_spks = max(1, len(self.spk_order), n_spk)
        
        self.lang_emb = nn.Embedding(n_langs, d)
        self.spk_emb = nn.Embedding(n_spks, d)
        self.spk_proj = nn.Linear(cfg.get("latent_dim", 64), d)
        self.spk = self.spk_emb  # Backward compat alias
        
        self.register_buffer("lat_mean", torch.zeros(cfg["latent_dim"]))
        self.register_buffer("lat_std", torch.ones(cfg["latent_dim"]))

    def _get_speaker_vec(self, spk: Optional[Union[int, torch.Tensor]], dev: torch.device, B: int) -> torch.Tensor:
        if spk is None:
            return torch.zeros(B, self.cfg["d"], device=dev)
        if isinstance(spk, int):
            spk = torch.tensor([spk], device=dev)
        if spk.dtype in (torch.int32, torch.int64):
            return self.spk_emb(spk)
        if spk.dim() == 2 and spk.shape[-1] == self.cfg.get("latent_dim", 64):
            return self.spk_proj(spk)
        if spk.dim() == 2 and spk.shape[-1] == self.cfg["d"]:
            return spk
        return torch.zeros(B, self.cfg["d"], device=dev)

    def _get_lang_vec(self, lang: Optional[Union[int, torch.Tensor]], dev: torch.device, B: int) -> torch.Tensor:
        if lang is None:
            return torch.zeros(B, self.cfg["d"], device=dev)
        if isinstance(lang, int):
            lang = torch.tensor([lang], device=dev)
        if lang.dtype in (torch.int32, torch.int64):
            return self.lang_emb(lang)
        if lang.dim() == 2 and lang.shape[-1] == self.cfg["d"]:
            return lang
        return torch.zeros(B, self.cfg["d"], device=dev)

    def _condition(self, ids, mask, cw, wstart, fw, fp, spk, lang=None):
        h, dur = self.net.text_stage(ids, mask)
        c = dur.clamp(min=1e-4) * mask
        done = c.cumsum(-1)
        word = cw.clamp(min=0)
        total = torch.zeros_like(c).scatter_add_(1, word, c).gather(1, word)
        cp = ((done - (done - c).gather(1, wstart) - 0.5 * c) / total.clamp(min=1e-8)).clamp(0.0, 1.0) * mask
        align_out = self.net.aligner(h, cw, cp, fw, fp, mask, cw.shape[1])
        s_vec = self._get_speaker_vec(spk, ids.device, ids.shape[0])
        l_vec = self._get_lang_vec(lang, ids.device, ids.shape[0])
        return align_out + (s_vec + l_vec)[:, None]

    def _velocity(self, x, cond, t, fmask):
        cos, sin = rope(torch.arange(x.shape[1], device=x.device), self.net.dh)
        return self.net.backbone(x, cond, t, fmask, cos, sin)

    @torch.inference_mode()
    def generate(self, ids: torch.Tensor, steps: int = 24, guidance: float = 2.2, speed: float = 1.0, seed: Optional[int] = None, speaker: int = 0, lang_idx: int = 0):
        dev = ids.device
        text_ids = ids[None]
        cw, ws = word_layout_from_ids(text_ids, self.net.stoi)
        mask = torch.ones_like(text_ids, dtype=torch.bool)
        _, dur = self.net.text_stage(text_ids, mask)
        dur = dur / speed
        counts = torch.zeros(1, int(cw.max()) + 1, device=dev).scatter_add_(1, cw, dur).round().clamp(1, 250).long()[0]

        # ADAPTIVE PROPORTIONAL DURATION HEAD:
        # 1. Short word / standalone article protection (>= 4 frames / 160ms)
        # 2. Multi-syllabic long word protection (>= 0.95 frames per phoneme)
        for w_idx in range(len(counts)):
            w_mask = (cw[0] == w_idx)
            w_token_ids = text_ids[0][w_mask]
            non_space = [self.net.vocab[t.item()] for t in w_token_ids if t.item() < len(self.net.vocab) and self.net.vocab[t.item()] != " "]
            n_non_space = len(non_space)
            if n_non_space <= 2:
                counts[w_idx] = max(4, int(counts[w_idx].item()))
            elif n_non_space >= 6:
                min_frames = int(math.ceil(n_non_space * 0.95))
                counts[w_idx] = max(min_frames, int(counts[w_idx].item()))

        fw, fp = frame_layout(counts.cpu())
        fw, fp = fw[None].to(dev), fp[None].to(dev)
        fmask = torch.ones_like(fw, dtype=torch.bool)
        cond = self._condition(text_ids, mask, cw, ws, fw, fp, spk=torch.tensor([speaker], device=dev), lang=torch.tensor([lang_idx], device=dev))
        
        g = torch.Generator(device=dev)
        if seed is not None:
            g.manual_seed(seed)
        else:
            g.manual_seed(torch.seed() % (2 ** 31))
            
        x = torch.randn(1, fw.shape[1], self.cfg["latent_dim"], device=dev, generator=g)

        def v(x_curr, t_curr):
            tt = torch.full((1,), t_curr, device=dev)
            vc = self._velocity(x_curr, cond, tt, fmask)
            if guidance == 1.0:
                return vc
            vu = self._velocity(x_curr, torch.zeros_like(cond), tt, fmask)
            return vu + guidance * (vc - vu)

        ts = torch.linspace(0, 1, steps + 1).tolist()
        for a, b in zip(ts[:-1], ts[1:]):
            x = x + (b - a) * v(x + (b - a) / 2 * v(x, a), (a + b) / 2)
        return (x[0] * self.lat_std + self.lat_mean).float()

# Backward compatibility alias
RapidoModel = MurivoModel


# ==============================================================================
# 3. EMBEDDED VOXCPM2 48 KHZ AUDIOVAE CODEC DECODER
# ==============================================================================

class CausalConv1d(nn.Conv1d):
    def __init__(self, *args, padding: int = 0, output_padding: int = 0, **kwargs):
        super().__init__(*args, **kwargs)
        self.__padding = padding
        self.__output_padding = output_padding

    def forward(self, x):
        x_pad = F.pad(x, (self.__padding * 2 - self.__output_padding, 0))
        return super().forward(x_pad)

class CausalTransposeConv1d(nn.ConvTranspose1d):
    def __init__(self, *args, padding: int = 0, output_padding: int = 0, **kwargs):
        super().__init__(*args, **kwargs)
        self.__padding = padding
        self.__output_padding = output_padding

    def forward(self, x):
        return super().forward(x)[..., : -(self.__padding * 2 - self.__output_padding)]

def WNCausalConv1d(*args, **kwargs):
    return weight_norm(CausalConv1d(*args, **kwargs))

def WNCausalTransposeConv1d(*args, **kwargs):
    return weight_norm(CausalTransposeConv1d(*args, **kwargs))

def snake(x: torch.Tensor, alpha: torch.Tensor) -> torch.Tensor:
    shape = x.shape
    x = x.reshape(shape[0], shape[1], -1)
    x = x + (alpha + 1e-9).reciprocal() * torch.sin(alpha * x).pow(2)
    return x.reshape(shape)

class Snake1d(nn.Module):
    def __init__(self, channels: int):
        super().__init__()
        self.alpha = nn.Parameter(torch.ones(1, channels, 1))

    def forward(self, x):
        return snake(x, self.alpha)

class CausalResidualUnit(nn.Module):
    def __init__(self, dim: int = 16, dilation: int = 1, kernel: int = 7, groups: int = 1):
        super().__init__()
        pad = ((kernel - 1) * dilation) // 2
        self.block = nn.Sequential(
            Snake1d(dim),
            WNCausalConv1d(dim, dim, kernel_size=kernel, dilation=dilation, padding=pad, groups=groups),
            Snake1d(dim),
            WNCausalConv1d(dim, dim, kernel_size=1),
        )

    def forward(self, x):
        return x + self.block(x)

class NoiseBlock(nn.Module):
    def __init__(self, dim: int):
        super().__init__()
        self.linear = WNCausalConv1d(dim, dim, kernel_size=1, bias=False)

    def forward(self, x):
        B, C, T = x.shape
        noise = torch.randn((B, 1, T), device=x.device, dtype=x.dtype)
        return x + noise * self.linear(x)

class CausalDecoderBlock(nn.Module):
    def __init__(self, input_dim: int = 16, output_dim: int = 8, stride: int = 1, groups: int = 1, use_noise_block: bool = False):
        super().__init__()
        layers = [
            Snake1d(input_dim),
            WNCausalTransposeConv1d(
                input_dim, output_dim, kernel_size=2 * stride, stride=stride,
                padding=math.ceil(stride / 2), output_padding=stride % 2,
            ),
        ]
        if use_noise_block:
            layers.append(NoiseBlock(output_dim))
        layers.extend([
            CausalResidualUnit(output_dim, dilation=1, groups=groups),
            CausalResidualUnit(output_dim, dilation=3, groups=groups),
            CausalResidualUnit(output_dim, dilation=9, groups=groups),
        ])
        self.block = nn.Sequential(*layers)
        self.input_channels = input_dim

    def forward(self, x):
        return self.block(x)

class SampleRateConditionLayer(nn.Module):
    def __init__(self, input_dim: int, sr_bin_buckets: int = 4, cond_type: str = "scale_bias", cond_dim: int = 128, out_layer: bool = False):
        super().__init__()
        self.cond_type = cond_type
        if cond_type in ("scale_bias", "scale_bias_init"):
            self.scale_embed = nn.Embedding(sr_bin_buckets, input_dim)
            self.bias_embed = nn.Embedding(sr_bin_buckets, input_dim)
            nn.init.ones_(self.scale_embed.weight)
            nn.init.zeros_(self.bias_embed.weight)
        elif cond_type == "add":
            self.cond_embed = nn.Embedding(sr_bin_buckets, input_dim)
            nn.init.normal_(self.cond_embed.weight)
        elif cond_type == "concat":
            self.cond_embed = nn.Embedding(sr_bin_buckets, cond_dim)
            out_dim = input_dim + cond_dim
        else:
            raise ValueError(f"Invalid cond_type: {cond_type}")

        self.out_layer = nn.Identity()

    def forward(self, x, sr_cond):
        if self.cond_type in ("scale_bias", "scale_bias_init"):
            x = x * self.scale_embed(sr_cond).unsqueeze(-1) + self.bias_embed(sr_cond).unsqueeze(-1)
        elif self.cond_type == "add":
            x = x + self.cond_embed(sr_cond).unsqueeze(-1)
        elif self.cond_type == "concat":
            x = torch.cat([x, self.cond_embed(sr_cond).unsqueeze(-1).repeat(1, 1, x.shape[-1])], dim=1)
        return self.out_layer(x)

class CausalDecoder(nn.Module):
    def __init__(
        self,
        input_channel: int,
        channels: int,
        rates: List[int],
        depthwise: bool = True,
        d_out: int = 1,
        use_noise_block: bool = False,
        sr_bin_boundaries: Optional[List[int]] = None,
        cond_type: str = "scale_bias",
        cond_dim: int = 128,
        cond_out_layer: bool = False,
    ):
        super().__init__()
        if depthwise:
            layers = [
                WNCausalConv1d(input_channel, input_channel, kernel_size=7, padding=3, groups=input_channel),
                WNCausalConv1d(input_channel, channels, kernel_size=1),
            ]
        else:
            layers = [WNCausalConv1d(input_channel, channels, kernel_size=7, padding=3)]

        for i, stride in enumerate(rates):
            inp = channels // 2**i
            out = channels // 2 ** (i + 1)
            grp = out if depthwise else 1
            layers.append(CausalDecoderBlock(inp, out, stride, groups=grp, use_noise_block=use_noise_block))

        layers.extend([
            Snake1d(out),
            WNCausalConv1d(out, d_out, kernel_size=7, padding=3),
            nn.Tanh(),
        ])

        if sr_bin_boundaries is None:
            self.model = nn.Sequential(*layers)
            self.sr_bin_boundaries = None
        else:
            self.model = nn.ModuleList(layers)
            self.register_buffer("sr_bin_boundaries", torch.tensor(sr_bin_boundaries, dtype=torch.int32))
            sr_buckets = len(sr_bin_boundaries) + 1
            cond_layers = []
            for layer in self.model:
                if isinstance(layer, CausalDecoderBlock):
                    cond_layers.append(SampleRateConditionLayer(layer.input_channels, sr_bin_buckets=sr_buckets, cond_type=cond_type))
                else:
                    cond_layers.append(None)
            self.sr_cond_model = nn.ModuleList(cond_layers)

    def get_sr_idx(self, sr: torch.Tensor):
        return torch.bucketize(sr, self.sr_bin_boundaries)

    def forward(self, x: torch.Tensor, sr_cond: Optional[torch.Tensor] = None):
        if self.sr_bin_boundaries is not None:
            sr_idx = self.get_sr_idx(sr_cond)
            for layer, cond_layer in zip(self.model, self.sr_cond_model):
                if cond_layer is not None:
                    x = cond_layer(x, sr_idx)
                x = layer(x)
            return x
        return self.model(x)

@dataclass
class AudioVAEConfig:
    encoder_dim: int = 128
    encoder_rates: List[int] = field(default_factory=lambda: [2, 5, 8, 8])
    latent_dim: int = 64
    decoder_dim: int = 2048
    decoder_rates: List[int] = field(default_factory=lambda: [8, 6, 5, 2, 2, 2])
    depthwise: bool = True
    sample_rate: int = 16000
    out_sample_rate: int = 48000
    use_noise_block: bool = False
    sr_bin_boundaries: Optional[List[int]] = field(default_factory=lambda: [20000, 30000, 40000])
    cond_type: str = "scale_bias"
    cond_dim: int = 128
    cond_out_layer: bool = False

class AudioVAE(nn.Module):
    """VoxCPM2 48 kHz Causal AudioVAE Decoder."""
    def __init__(self, config: Optional[AudioVAEConfig] = None):
        super().__init__()
        if config is None:
            config = AudioVAEConfig()
        self.config = config
        self.out_sample_rate = config.out_sample_rate
        self.decoder = CausalDecoder(
            input_channel=config.latent_dim,
            channels=config.decoder_dim,
            rates=config.decoder_rates,
            depthwise=config.depthwise,
            use_noise_block=config.use_noise_block,
            sr_bin_boundaries=config.sr_bin_boundaries,
            cond_type=config.cond_type,
            cond_dim=config.cond_dim,
            cond_out_layer=config.cond_out_layer,
        )

    def decode(self, z: torch.Tensor, sr_cond: Optional[torch.Tensor] = None) -> torch.Tensor:
        if sr_cond is None:
            sr_cond = torch.tensor([self.out_sample_rate], device=z.device, dtype=torch.int32)
        return self.decoder(z, sr_cond)


# ==============================================================================
# 4. HIGH-LEVEL SYNTHESIZER API
# ==============================================================================

DEFAULT_MODELS: Dict[str, str] = {
    "yoruba":   "murivo_tts_octa.pt",
    "hausa":    "murivo_tts_octa.pt",
    "igbo":     "murivo_tts_octa.pt",
    "swahili":  "murivo_tts_octa.pt",
    "twi":      "murivo_tts_octa.pt",
    "luganda":  "murivo_tts_octa.pt",
    "fulfulde": "murivo_tts_octa.pt",
    "luo":      "murivo_tts_octa.pt",
}

LEGACY_MODEL_FALLBACKS: Dict[str, List[str]] = {
    "yoruba":  ["murivo2_polish_v4_final.pt", "murivo_21m_yoruba.pt", "rapido_yoruba_stage2_final.pt"],
    "hausa":   ["murivo2_polish_v4_final.pt", "murivo_21m_hausa.pt", "rapido_hausa_stage2_final.pt"],
    "igbo":    ["murivo2_polish_v4_final.pt", "murivo_21m_igbo.pt", "rapido_igbo_stage2_final.pt"],
    "swahili": ["murivo2_polish_v4_final.pt"],
    "twi":     ["murivo2_polish_v4_final.pt"],
    "luganda": ["murivo2_polish_v4_final.pt"],
    "fulfulde":["murivo2_polish_v4_final.pt"],
    "luo":     ["murivo2_polish_v4_final.pt"],
}

class MurivoSynthesizer:
    """Unified Standalone TTS Synthesizer for English, Yorùbá, Hausa, and Igbo."""
    def __init__(
        self,
        checkpoint_path: Optional[str] = None,
        vae_path: Optional[Union[str, AudioVAE]] = None,
        language: Optional[str] = None,
        device: Optional[str] = None,
    ):
        if device is None:
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            self.device = device

        target_ckpt = checkpoint_path
        if not target_ckpt:
            chosen = (language or "english").lower()
            if chosen in DEFAULT_MODELS:
                target_ckpt = DEFAULT_MODELS[chosen]
            else:
                raise ValueError(f"Unknown language '{language}'. Choose from: {list(DEFAULT_MODELS.keys())}")

        search_dirs = [
            "",
            os.path.dirname(os.path.abspath(__file__)),
            os.getcwd(),
            os.path.join(os.getcwd(), "murivo2_evaluations"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "murivo2_evaluations"),
            os.path.join(os.getcwd(), "murivo_wazobia_showcase_audio"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "murivo_wazobia_showcase_audio"),
            os.path.join(os.getcwd(), "rapido_wazobia_showcase_audio"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "rapido_wazobia_showcase_audio"),
        ]

        targets_to_try = [target_ckpt]
        for lang_k, default_name in DEFAULT_MODELS.items():
            if target_ckpt == default_name:
                targets_to_try.extend(LEGACY_MODEL_FALLBACKS.get(lang_k, []))
                break

        resolved_ckpt = None
        for t in targets_to_try:
            for d in search_dirs:
                p = os.path.join(d, t) if d else t
                if p and os.path.exists(p) and not os.path.isdir(p):
                    resolved_ckpt = p
                    break
            if resolved_ckpt:
                break

        if not resolved_ckpt:
            raise FileNotFoundError(f"Checkpoint not found: '{target_ckpt}' in search paths.")

        print(f"📦 Loading Murivo Checkpoint: {resolved_ckpt}...")
        ck = torch.load(resolved_ckpt, map_location="cpu", weights_only=False)
        self.cfg = ck["cfg"]
        self.vocab = ck["vocab"]
        self.step = ck.get("step", 0)

        # Detect language if not provided
        if language is None:
            if "ɓ" in self.vocab or "ƙ" in self.vocab:
                self.language = "hausa"
            elif "ẹ" in self.vocab or "ṣ" in self.vocab:
                self.language = "yoruba"
            elif "ị" in self.vocab or "ụ" in self.vocab:
                self.language = "igbo"
            else:
                self.language = "english"
        else:
            self.language = language.lower()

        print(f"🌐 Initialized Language: {self.language.upper()} (Step {self.step})")
        if self.language in ["english", "en", "ljspeech"]:
            self.frontend = EnglishPhoneticFrontend(self.vocab)
        else:
            self.frontend = NigerianFrontend(self.vocab, self.language)

        # Instantiate Acoustic Model with dynamic speaker & language tables
        self.lang_order = list(ck.get("lang_order", ["english"]))
        self.spk_order = list(ck.get("spk_order", [f"spk_{i}" for i in range(len(self.lang_order))]))
        n_spk = max(1, len(self.spk_order))
        self.model = RapidoModel(self.cfg, self.vocab, n_spk=n_spk, lang_order=self.lang_order, spk_order=self.spk_order)
        
        # Load EMA weights
        state_dict = ck.get("ema", ck.get("model", ck))
        missing, unexpected = self.model.load_state_dict({k: v.float() for k, v in state_dict.items() if k in self.model.state_dict()}, strict=False)
        self.model = self.model.to(self.device).eval()
        print(f"✅ Acoustic Model Loaded ({sum(p.numel() for p in self.model.parameters())/1e6:.1f}M parameters on {self.device})")
        print(f"👥 Available Speakers ({len(self.spk_order)}): {', '.join(f'{i}:{name}' for i, name in enumerate(self.spk_order))}")

        # Load AudioVAE
        if isinstance(vae_path, AudioVAE):
            self.vae = vae_path
            print("✅ AudioVAE Codec Reused.")
        else:
            self.vae = AudioVAE(AudioVAEConfig()).to(self.device).eval()
            self._load_vae_weights(vae_path)

    def _load_vae_weights(self, vae_path: Optional[str] = None):
        """Load AudioVAE codec weights from local file or download from OpenBMB."""
        candidates = [
            vae_path,
            "audiovae.pth",
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "audiovae.pth"),
            os.path.join(os.getcwd(), "audiovae.pth"),
            os.path.join(os.getcwd(), "murivo_wazobia_showcase_audio", "audiovae.pth"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "murivo_wazobia_showcase_audio", "audiovae.pth"),
            os.path.join(os.getcwd(), "rapido_wazobia_showcase_audio", "audiovae.pth"),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "rapido_wazobia_showcase_audio", "audiovae.pth"),
        ]
        resolved_vae = None
        for c in candidates:
            if c and os.path.exists(c):
                resolved_vae = c
                break

        if not resolved_vae:
            # Check HuggingFace cache or download
            try:
                from huggingface_hub import hf_hub_download
                token = os.environ.get("HF_TOKEN")
                print("📥 Fetching VoxCPM2 AudioVAE from HuggingFace (openbmb/VoxCPM2)...")
                resolved_vae = hf_hub_download("openbmb/VoxCPM2", "audiovae.pth", token=token)
            except Exception as e:
                raise RuntimeError(
                    f"Could not locate audiovae.pth locally and HF download failed: {e}.\n"
                    f"Please place 'audiovae.pth' in the working directory or pass --vae path/to/audiovae.pth"
                )

        print(f"🔊 Loading AudioVAE Codec: {resolved_vae}...")
        vae_sd = torch.load(resolved_vae, map_location="cpu", weights_only=True)
        if "state_dict" in vae_sd:
            vae_sd = vae_sd["state_dict"]
        
        # Load decoder weights into AudioVAE
        self.vae.load_state_dict(vae_sd, strict=False)
        print("✅ AudioVAE Codec Ready (48 kHz Studio Synthesis).")

    def resolve_speaker_id(self, speaker: Union[int, str]) -> int:
        """Resolve integer index or speaker name into a valid embedding index."""
        if isinstance(speaker, int):
            if 0 <= speaker < len(self.spk_order):
                return speaker
            print(f"⚠️ Speaker index {speaker} out of range [0, {len(self.spk_order)-1}]. Defaulting to 0 ({self.spk_order[0]}).")
            return 0
        speaker_str = str(speaker).strip().lower()
        if speaker_str.isdigit():
            idx = int(speaker_str)
            if 0 <= idx < len(self.spk_order):
                return idx
            print(f"⚠️ Speaker index {idx} out of range. Defaulting to 0.")
            return 0
        for i, name in enumerate(self.spk_order):
            if name.lower() == speaker_str or speaker_str in name.lower():
                return i
        print(f"⚠️ Speaker name '{speaker}' not found in {self.spk_order}. Defaulting to 0 ({self.spk_order[0]}).")
        return 0

    @torch.inference_mode()
    def synthesize(
        self,
        text: str,
        guidance: float = 1.8,
        speed: float = 1.0,
        steps: int = 20,
        speaker: Union[int, str] = 0,
        seed: Optional[int] = None,
    ) -> np.ndarray:
        """
        Synthesize text into a 48 kHz mono float32 numpy audio waveform.
        
        Args:
            text: Raw input text.
            guidance: Classifier-Free Guidance (CFG). Recommended: 1.8 for maximum crispness.
            speed: Speaking tempo multiplier (1.0 = natural conversational pace).
            steps: Number of Euler flow-matching integration steps (20 is optimal).
            speaker: Speaker ID (integer index or name like 'victor', 'blessing', 'default').
            seed: Optional integer seed for reproducibility.
            
        Returns:
            np.ndarray: 48,000 Hz 1D float32 array in range [-1.0, 1.0].
        """
        norm_text = self.frontend.normalize(text)
        if not norm_text:
            return np.zeros(0, dtype=np.float32)

        token_ids = torch.tensor(self.frontend.encode(norm_text), device=self.device)
        spk_idx = self.resolve_speaker_id(speaker)
        
        # DiT Latent Generation (25 Hz latents)
        t0 = time.time()
        lang_idx = self.model.lang2idx.get(self.language, 0)
        lat = self.model.generate(
            token_ids,
            steps=steps,
            guidance=guidance,
            speed=speed,
            seed=seed,
            speaker=spk_idx,
            lang_idx=lang_idx,
        )
        dit_time = time.time() - t0

        # AudioVAE Decode to 48 kHz Waveform
        t1 = time.time()
        wav = self.vae.decode(lat.T[None]).float().reshape(-1).cpu().numpy()
        vae_time = time.time() - t1

        dur = len(wav) / 48000.0
        rtf = (dit_time + vae_time) / max(dur, 1e-4)
        print(f"⚡ Synthesized {dur:.2f}s audio in {(dit_time+vae_time)*1000:.1f}ms (DiT: {dit_time*1000:.1f}ms, VAE: {vae_time*1000:.1f}ms | RTF: {rtf:.3f})")
        return wav

    def save_wav(self, audio: np.ndarray, output_path: str, sample_rate: int = 48000):
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        if sf is not None:
            sf.write(output_path, audio, sample_rate)
        else:
            # Fallback to standard library wave module (16-bit PCM)
            audio_clipped = np.clip(audio, -1.0, 1.0)
            audio_int16 = (audio_clipped * 32767.0).astype(np.int16)
            with wave.open(output_path, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sample_rate)
                wf.writeframes(audio_int16.tobytes())
        print(f"💾 Saved 48 kHz Audio: {output_path} ({len(audio)/sample_rate:.2f}s)")


# Public API Aliases
MurivoTTS = MurivoSynthesizer
RapidoTTS = MurivoSynthesizer
RapidoSynthesizer = MurivoSynthesizer


# ==============================================================================
# 5. CLI INTERFACE
# ==============================================================================

def main():
    parser = argparse.ArgumentParser(
        description="Murivo TTS: Standalone 48 kHz Multi-Lingual Speech Synthesizer.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--lang",
        type=str,
        default=None,
        choices=["english", "yoruba", "hausa", "igbo"],
        help="Language to synthesize (auto-loads murivo_21m_<lang>.pt if --checkpoint omitted)",
    )
    parser.add_argument(
        "--checkpoint",
        type=str,
        default=None,
        help="Path to custom Murivo .pt checkpoint (e.g. murivo_21m_english.pt)",
    )
    parser.add_argument(
        "--vae",
        type=str,
        default=None,
        help="Path to audiovae.pth (auto-downloads from HuggingFace if omitted)",
    )
    parser.add_argument(
        "--text",
        type=str,
        default="Welcome! This audio is synthesized natively at 48 kilohertz with Murivo TTS.",
        help="Text to synthesize",
    )
    parser.add_argument(
        "--out",
        type=str,
        default="output.wav",
        help="Output .wav destination path",
    )
    parser.add_argument("--guidance", type=float, default=1.8, help="Classifier-Free Guidance (CFG scale)")
    parser.add_argument("--speed", type=float, default=1.0, help="Speaking rate multiplier")
    parser.add_argument("--steps", type=int, default=20, help="Euler flow-matching ODE steps")
    parser.add_argument("--speaker", type=str, default="0", help="Speaker index or name (e.g. 0, 'victor', 'blessing', 'default')")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for reproducibility")
    parser.add_argument("--device", type=str, default=None, help="Device ('cuda', 'cpu', or auto-detect if None)")

    args = parser.parse_args()

    chosen_lang = args.lang
    if not chosen_lang and not args.checkpoint:
        chosen_lang = "english"

    synthesizer = MurivoTTS(
        checkpoint_path=args.checkpoint,
        vae_path=args.vae,
        language=chosen_lang,
        device=args.device,
    )

    audio = synthesizer.synthesize(
        text=args.text,
        guidance=args.guidance,
        speed=args.speed,
        steps=args.steps,
        speaker=args.speaker,
        seed=args.seed,
    )

    synthesizer.save_wav(audio, args.out, sample_rate=48000)

if __name__ == "__main__":
    main()
