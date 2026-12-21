# Meeting transcription quality

A repeatable before/after measurement of meeting transcription. `scripts/test-meetings-transcription-e2e.ts`
opens ElevenLabs sessions with the server's own session builder (the meeting `others` track, diarized),
streams real meetings through `@sim/speech-protocol` at real-time pace, and scores what comes back against
the AMI Meeting Corpus' manual transcripts. The desktop's track splitting and session hand-over are not
exercised.

## Data

Six AMI meetings (University of Edinburgh, CC BY 4.0): ES2004a, ES2008a, ES2011a, IS1009a, TS3003a
(teams designing a remote control) and EN2002a (unscripted). Each is cut to its first 10 minutes of the
Mix-Headset recording, with the speaker-attributed word reference from `ami_public_manual_1.6.2.zip`:

- audio: `https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/<id>/audio/<id>.Mix-Headset.wav`
- words: `https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip`

The Hugging Face mirror (`edinburghcstr/ami`) holds utterances already cut by the Kaldi recipe, not continuous meetings, so
it is not used.

## Run

```bash
sudo apt-get install -y ffmpeg
python3 apps/sim/scripts/meetings-eval/fetch_ami.py --out /data/ami   # stdlib only; ~350 MB cached

cd apps/sim
MEETINGS_EVAL_DATA=/data/ami \
MEETINGS_EVAL_REPORT_PATH=/data/eval/$(git rev-parse --short HEAD)/report.json \
MEETINGS_EVAL_CONFIG=baseline,keyterms,turn,no-names \
  bun --no-env-file scripts/test-meetings-transcription-e2e.ts
```

It needs `ELEVENLABS_API_KEY` and nothing else. `MEETINGS_EVAL_CONCURRENCY` limits parallel sessions
(default: all meetings at once). Configurations run one after another, about 11 minutes each. The JSON
report holds every segment, speaker label, merge and name with its receive time; `report.md` beside it
is the summary.

## Configurations

| Name | What changes from production |
| --- | --- |
| `baseline` | Nothing: the server's meeting session, diarized with `infer_speaker_names`. Production also sends the meeting's key terms (owner, organization, invitees); AMI has no such metadata, so none are sent |
| `keyterms` | The remote-control scenario's domain terms as key terms (none for EN meetings). AMI has no real names, so this mostly checks key terms do no harm |
| `turn` | `commit_strategy=turn_prediction`; the 0.5 s silence threshold still commits on its own |
| `no-names` | `infer_speaker_names=false`, to see what naming speakers costs |

Add one in `CONFIGS` in the harness; every difference from production lives there.

## Metrics

- **WER**: every segment's text in order against the reference words in time order, lowercased, without
  punctuation, bracketed sound events or fillers (um, uh, mm-hmm, ...). Numbers are not spelled out, so a
  digit the reference spells counts as an error; compare runs, not absolute values.
- **Lines with a speaker**: non-empty segments that end with a speaker label, after merges.
- **Speaker accuracy**: each found speaker is mapped to the real speaker it overlaps most; the share of
  timed words whose mapped speaker is speaking at the word's midpoint.
- **Split / late**: segments the protocol split into a line per speaker where the speaker changed, and
  segments reported whole because who spoke them came too late. Splitting happens in the protocol, so
  compare a run before and after a protocol change to see what it does to speaker accuracy.
- **Speaker before line**: lines whose speaker label arrived before the line itself.
- **Commit p50 / p90**: from the end of a line's last word in the audio to the line arriving, including
  the wait for who spoke it.
- **Names**: the final `speaker_names` map, where the protocol reports one.
- **App names**: how the server would name voices from Zoom's speaking indicator, which is simulated from the
  reference (each person lit 0.7 s after they start and held 1 s after they stop): the share of timed words
  whose voice gets a name, and the share of those named right. It checks the matching, not any real app.

## Cost

ElevenLabs bills about $0.22 an hour of audio, $0.27 with key terms: one configuration over the six
10-minute excerpts is about $0.25.
