# Composing with VibeMIDI

`compose_section` composes from a **blueprint**. You decide the plan; code places the voices, checks them and writes them into openDAW.

## Blueprint

```json
{
  "title": "Grand Organ",
  "key": "C minor",
  "meter": [4, 4],
  "bpm": 76,
  "ensemble": "organ",
  "sections": [
    { "name": "Intro", "bars": 4, "texture": "chorale", "dynamic": 0.9, "chords": ["Cm", "Fm", "G7", "Cm"] },
    { "name": "Toccata", "bars": 8, "texture": "toccata", "dynamic": 1,
      "chords": ["Cm", "Ab", "Fm", "G7", "Cm", "Eb", "Fm", "G7"] },
    { "name": "Chorale", "bars": 4, "texture": "melody", "dynamic": 0.6, "chords": ["Cm", "Fm", "G7", "Cm"],
      "theme": [
        { "pitch": "G4", "beats": 2 }, { "pitch": "C5", "beats": 1 }, { "pitch": "D5", "beats": 1 },
        { "pitch": "Eb5", "beats": 2 }, { "pitch": "C5", "beats": 2 },
        { "pitch": "D5", "beats": 2 }, { "pitch": "B4", "beats": 2 },
        { "pitch": "C5", "beats": 4 }
      ] },
    { "name": "Finale", "bars": 2, "texture": "chorale", "dynamic": 1, "chords": ["Fm", "G7", "Cm", "Cm"] }
  ]
}
```

- **Chords:** 1, 2 or 4 symbols per bar (1 or 3 in 3/4 and 6/8), spread evenly. Qualities: major, `m`, `7`, `m7`, `dim`, `dim7`, `m7b5`, `aug`, `sus2`, `sus4`, `7sus4`, `6`, `m6`, `9`, `add9`, and `maj7` (arpeggio texture only). Write a slash bass (`Fm/Ab`) only when you want that bass; otherwise the voicer picks inversions to avoid parallels.
- **Cadences:** end sections on V (half cadence) or V-I. The last section should end on the tonic.
- **Theme** (melody texture only): pitches between C4 and C6, lengths in quarter notes, `null` for a rest. It must fill the section exactly. Put chord tones on strong beats; move by step between them. A theme note a semitone from a chord tone on the beat (F over C major) fails the checks.
- **Fugue** (fugue texture): the `theme` is the subject, 1-4 whole bars, within an octave and a fifth. Entries come in turn, one per subject length: subject (tonic), answer (a fifth up), subject, answer (organ has four voices, piano three); bars left over are an episode. Write chords for each entry: the subject's harmony in the tonic, then the same progression a fifth higher for the answer (in minor the answer's key is the dominant minor, with a major V), and for the episode a sequence back to V or the tonic. The subject should outline its harmony (chord tones on strong beats).
- **Dynamic:** 0 soft to 1 full. Contrast matters more than the number: a quiet middle makes a loud ending.
- **Ensembles:** `organ` (Manual I, Manual II, Pedal) or `piano` (RH, LH).
- **Loop:** `"loop": true` for music that repeats (games, backgrounds). The opening is voiced from the closing chord, the seam is checked, and the last section sets openDAW's loop to the whole piece.

## Length

In 4/4, bars = seconds × BPM ÷ 240. At 76 BPM, 24 bars last about 76 seconds.

| Use | Typical length | Notes |
|---|---|---|
| 게임 (반복) | 8-16 bars | A loop form with `"loop": true`; end on a chord that leads back to the first (often V) |
| 영상 | to the scene length | Ask the length if unknown |
| 감상 | 1-3 minutes | A form with an arc: quiet middle, full ending |
| 연습 | 8-16 bars | Slower tempo, simple textures |

## When a section fails

`written: false` comes with the errors and their bars. Usually:

- *Semitone clash on the beat*: the theme has a note a semitone from a chord tone. Change that theme note or the chord.
- *No voicing avoids parallels*: change the chord or add a slash bass.
- *Range*: move the theme into C4-C6.

Tell the user what you changed if the blueprint was already approved.
