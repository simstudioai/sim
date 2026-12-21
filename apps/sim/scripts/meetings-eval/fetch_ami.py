"""Fetches the fixed AMI Meeting Corpus excerpts the meeting transcription harness measures.

For each meeting it writes, into --out:
  <id>.wav   the first --duration seconds (after --offset) of the Mix-Headset recording,
             16 kHz mono PCM16
  <id>.json  the manual word-level reference for that excerpt:
             {"meeting", "source", "excerpt", "speakers", "words": [{text, startMs, endMs, speaker}]}
             with times relative to the start of the excerpt and speakers as AMI's channel
             letters (A-E)

Sources (University of Edinburgh, CC BY 4.0):
  audio       https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/<id>/audio/<id>.Mix-Headset.wav
  annotations https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip
              (words/<id>.<letter>.words.xml, one file per speaker)

Standard library only; needs ffmpeg on PATH. Downloads are cached in --cache, so a rerun only
re-cuts the excerpts. The server rate-limits with 503s, so every download retries with backoff.

  python3 apps/sim/scripts/meetings-eval/fetch_ami.py --out /data/ami
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
import wave
import xml.etree.ElementTree as ET
import zipfile

MEETINGS = ["ES2004a", "ES2008a", "ES2011a", "IS1009a", "TS3003a", "EN2002a"]
AUDIO_URL = "https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/{id}/audio/{id}.Mix-Headset.wav"
ANNOTATIONS_URL = "https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip"
LICENSE = "CC BY 4.0, AMI Meeting Corpus, University of Edinburgh"
USER_AGENT = "meetings-eval-fetch/1.0"
RETRY_DELAYS_SECONDS = [5, 10, 20, 40, 60, 60]


def download(url: str, path: str) -> None:
    """Downloads url to path once; a file is only ever renamed into place whole."""
    if os.path.exists(path):
        return
    for attempt, delay in enumerate([0, *RETRY_DELAYS_SECONDS]):
        time.sleep(delay)
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                expected = int(response.headers.get("Content-Length") or -1)
                partial = f"{path}.part"
                with open(partial, "wb") as out:
                    shutil.copyfileobj(response, out, length=1 << 20)
            if expected >= 0 and os.path.getsize(partial) != expected:
                raise OSError(f"short download: {os.path.getsize(partial)} of {expected} bytes")
            os.replace(partial, path)
            print(f"  downloaded {url}", file=sys.stderr)
            return
        except OSError as error:
            status = getattr(error, "code", None)
            if status is not None and status < 500 and status != 429:
                raise
            print(f"  attempt {attempt + 1} for {url} failed: {error}", file=sys.stderr)
    raise RuntimeError(f"could not download {url}")


def cut_excerpt(source: str, target: str, offset: float, duration: float) -> float:
    """Writes [offset, offset + duration) of source as 16 kHz mono PCM16; returns its length in seconds."""
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-loglevel", "error", "-y",
            "-ss", str(offset), "-t", str(duration), "-i", source,
            "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            "-map_metadata", "-1", "-fflags", "+bitexact", target,
        ],
        check=True,
    )
    with wave.open(target, "rb") as excerpt:
        return excerpt.getnframes() / excerpt.getframerate()


def reference_words(archive: zipfile.ZipFile, meeting: str, offset: float, duration: float):
    """The excerpt's spoken words from every speaker's words file, in time order.

    Only <w> elements count (vocal sounds, gaps and disfluency markers are separate elements);
    punctuation (punc="true"), truncated words (trunc="true") and words without times are left out.
    """
    pattern = re.compile(rf"(^|/){re.escape(meeting)}\.([A-Z])\.words\.xml$")
    files = [(name, match.group(2)) for name in archive.namelist() if (match := pattern.search(name))]
    if not files:
        raise RuntimeError(f"no words files for {meeting} in the annotations")
    words = []
    skipped = 0
    for name, speaker in files:
        with archive.open(name) as handle:
            root = ET.parse(handle).getroot()
        for element in root.iter():
            if element.tag.rsplit("}", 1)[-1] != "w":
                continue
            text = (element.text or "").strip()
            if not text or element.get("punc") == "true" or element.get("trunc") == "true":
                continue
            try:
                start = float(element.get("starttime", ""))
                end = float(element.get("endtime", ""))
            except ValueError:
                skipped += 1
                continue
            if start < offset or end > offset + duration or end < start:
                continue
            words.append(
                {
                    "text": text,
                    "startMs": round((start - offset) * 1000),
                    "endMs": round((end - offset) * 1000),
                    "speaker": speaker,
                }
            )
    words.sort(key=lambda word: (word["startMs"], word["endMs"], word["speaker"]))
    if skipped:
        print(f"  {meeting}: {skipped} words without times left out", file=sys.stderr)
    return words


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, help="where <id>.wav and <id>.json go")
    parser.add_argument("--cache", help="where full downloads are kept (default: <out>/.cache)")
    parser.add_argument("--offset", type=float, default=0.0, help="excerpt start, seconds")
    parser.add_argument("--duration", type=float, default=600.0, help="excerpt length, seconds")
    parser.add_argument("--meetings", nargs="+", default=MEETINGS, help="AMI meeting ids")
    args = parser.parse_args()

    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is not on PATH (apt-get install -y ffmpeg)")
    os.makedirs(args.out, exist_ok=True)
    cache = args.cache or os.path.join(args.out, ".cache")
    os.makedirs(cache, exist_ok=True)

    annotations = os.path.join(cache, "ami_public_manual_1.6.2.zip")
    download(ANNOTATIONS_URL, annotations)
    with zipfile.ZipFile(annotations) as archive:
        for meeting in args.meetings:
            print(f"{meeting}", file=sys.stderr)
            audio_url = AUDIO_URL.format(id=meeting)
            full = os.path.join(cache, f"{meeting}.Mix-Headset.wav")
            download(audio_url, full)
            seconds = cut_excerpt(full, os.path.join(args.out, f"{meeting}.wav"), args.offset, args.duration)
            words = reference_words(archive, meeting, args.offset, seconds)
            reference = {
                "meeting": meeting,
                "source": {"audio": audio_url, "annotations": ANNOTATIONS_URL, "license": LICENSE},
                "excerpt": {"offsetSeconds": args.offset, "durationSeconds": seconds},
                "speakers": sorted({word["speaker"] for word in words}),
                "words": words,
            }
            with open(os.path.join(args.out, f"{meeting}.json"), "w") as out:
                json.dump(reference, out, indent=1)
            print(f"  {seconds:.0f} s, {len(words)} words, speakers {reference['speakers']}", file=sys.stderr)


if __name__ == "__main__":
    main()
