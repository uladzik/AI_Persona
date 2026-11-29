// Puts the chosen face into test scenes on each candidate pipeline.
// Usage: pnpm scenes [--only=<pipeline id>] [--scene=<n>] [--bg=<real place photo>] <face.jpg> [more references...]
import { describePersona, loadPersona } from "./lib/canon.js";
import { budgetLine, generate, uploadLocal } from "./lib/fal.js";

interface Scene {
  action: string;
  face: string;
  place?: string; // only used when no real place photo is given with --bg
}

// The reference is a still portrait; each scene states how her face reacts, so the portrait's pose is not copied.
const SCENES: Scene[] = [
  {
    action: "running along a city river embankment at sunrise, sportswear, mid-stride",
    face: "breathing hard through parted lips, squinting into the low sun, flushed cheeks, sweat on forehead, hair strands stuck to her temple",
  },
  {
    action: "in a gym doing a dumbbell row",
    face: "focused effort, jaw tense, sweaty skin, flushed face",
  },
  { action: "sitting in a cafe holding a flat white, window light", face: "laughing with eyes crinkled, relaxed" },
  { action: "selfie on a mountain hiking trail, windy hair, backpack straps", face: "wide genuine smile, wind-reddened cheeks" },
  { action: "at home on a yoga mat stretching, morning light, casual top", face: "calm, eyes half closed, no makeup" },
  {
    action:
      "standing barefoot on an ordinary public sea beach at midday after a run, full-body shot from head to toe: both " +
      "feet fully inside the frame, sand with footprints visible below her feet, small gap above her head. Relaxed " +
      "asymmetric pose: weight on one leg, body turned three-quarters to the camera, one hand holding a water bottle, " +
      "the other pulling out an earphone, glancing to the side. Realistic adult proportions. Slim, lean legs with " +
      "natural shape, not muscular, not thick; lightly toned arms. Grey tank top, plain black running shorts, plain " +
      "unbranded running shoes lying on the sand next to her. Photographed by a friend 3 metres away with the phone's " +
      "main 1x camera, not a selfie",
    face: "catching her breath, soft half smile, light sweat",
    place:
      "Behind her: flat sea, a few small distant people, a beach umbrella, plain hazy sky. Plain midday daylight " +
      "from above, no golden hour, no rim light",
  },
  {
    action:
      "cooling down on a forest trail after a trail run, standing on the gravel path, full-body shot from head to toe " +
      "with both feet inside the frame. Weight on one leg, one hand on her hip, looking down at her sports watch on " +
      "the other wrist. Slim, lean legs, not muscular, not thick. Grey tank top, plain black running shorts, plain " +
      "unbranded trail shoes with dust on them. Photographed by a friend 3 metres away with the phone's main 1x camera",
    face: "slightly out of breath, relaxed, light sweat on her forehead",
  },
  {
    action:
      "pausing on a dry mountain hiking trail, full-body shot from head to toe with both feet inside the frame, body " +
      "turned three-quarters, looking back over her shoulder at the camera. Thumbs hooked into the straps of a small " +
      "plain daypack. Slim, lean legs, not muscular, not thick. Grey tank top, plain black hiking shorts, plain " +
      "unbranded hiking shoes. Photographed by a friend 3 metres away with the phone's main 1x camera",
    face: "squinting a little in the sun, wide genuine smile, sun-flushed cheeks",
  },
];

const REALISM =
  "Candid photo taken on an iPhone by a friend, unretouched skin with visible pores and uneven tone, no makeup, " +
  "matte natural lips, imperfect framing, no brand logos on clothing. Smartphone deep depth of field: the background " +
  "is as sharp and detailed as she is, no bokeh, no background blur, no cinematic colour grading, slightly flat colours.";

const SEEDREAM = { endpoint: "fal-ai/bytedance/seedream/v4.5/edit", usd: 0.04, size: { image_size: "portrait_4_3" } };
// 1K output (~1 MP) smears background detail; 2K is billed at 1.5x the $0.08 base rate.
const NANOBANANA = { endpoint: "fal-ai/nano-banana-2/edit", usd: 0.12, size: { aspect_ratio: "3:4", resolution: "2K" } };
const FLUX = { endpoint: "fal-ai/flux-2-pro", usd: 0.03, size: { image_size: "portrait_4_3" } }; // $0.03/MP, ≈1 MP

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const only = flag("only");
const sceneNo = flag("scene");
const bg = flag("bg");
const refs = args.filter((a) => !a.startsWith("--"));
if (refs.length === 0) throw new Error("Pass at least one reference image path");

const imageUrls = await Promise.all(refs.map(uploadLocal));
// A real photo of the place: generated backgrounds come out soft no matter what the prompt says.
const bgUrl = bg ? await uploadLocal(bg) : undefined;
const look = describePersona(loadPersona());
const outDir = `output/scenes-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}`;

const IDENTITY = "keep her identity (face shape, eye colour, freckle pattern, haircut), but not the portrait's pose or expression.";

const editPrompt = (s: Scene) =>
  bgUrl
    ? "Image 1 is a real, unedited phone photo of a place. Add the woman from image 2 into image 1 as if she had been " +
      `standing there when this photo was taken: ${IDENTITY} ${look} Her pose: ${s.action}. Her face: ${s.face}. ` +
      "Keep everything else in image 1 exactly as it is: framing, horizon, sky, ground texture, and the sharpness, " +
      "noise and colours of the background. Light her with the same sun as image 1 and add her shadow on the ground. " +
      `Her freckles stay as dense and visible as in image 2. ${REALISM}`
    : `The same woman as in the reference image: ${IDENTITY} ${look} Scene: ${s.action}` +
      `${s.place ? `. ${s.place}` : ""}. Her face: ${s.face}. ${REALISM}`;

const editImages = () => (bgUrl ? [bgUrl, ...imageUrls] : imageUrls);

const edit =
  (m: typeof SEEDREAM | typeof NANOBANANA) =>
  async (s: Scene, name: string): Promise<string> =>
    (await generate(m.endpoint, { prompt: editPrompt(s), image_urls: editImages(), ...m.size }, m.usd, outDir, name))[0];

// Edit models build the whole body around the face close-up (big head, pasted-on light), so the body comes
// from a text-to-image model first and only the face is swapped in from the reference.
async function fluxSwap(s: Scene, name: string): Promise<string> {
  const bodyPrompt = `Photo of a ${look} Scene: ${s.action}. Her face: ${s.face}. ${REALISM}`;
  const [body] = await generate(FLUX.endpoint, { prompt: bodyPrompt, output_format: "jpeg", ...FLUX.size }, FLUX.usd, outDir, `${name}-body`);
  const swapPrompt =
    "Image 1 is the photo to keep. Replace only the face of the woman in image 1 with the woman from image 2: her face " +
    "shape, eye colour, freckle pattern and haircut. Keep everything else from image 1 unchanged: body, proportions, " +
    `pose, clothes, lighting, background and framing. Light the face like the rest of image 1. Her expression: ${s.face}.`;
  const [file] = await generate(
    SEEDREAM.endpoint,
    { prompt: swapPrompt, image_urls: [await uploadLocal(body), ...imageUrls], ...SEEDREAM.size },
    SEEDREAM.usd,
    outDir,
    name,
  );
  return file;
}

const PIPELINES = [
  { id: "seedream", run: edit(SEEDREAM) },
  { id: "nanobanana", run: edit(NANOBANANA) },
  { id: "fluxswap", run: fluxSwap },
];

const pipelines = only ? PIPELINES.filter((p) => only.split(",").includes(p.id)) : PIPELINES;
if (pipelines.length === 0) throw new Error(`Unknown pipeline "${only}"; known: ${PIPELINES.map((p) => p.id).join(", ")}`);
const picked = sceneNo ? [Number(sceneNo) - 1] : SCENES.map((_, i) => i);
if (picked.some((i) => !SCENES[i])) throw new Error(`Scene must be 1..${SCENES.length}`);

for (const i of picked) {
  for (const p of pipelines) process.stdout.write(`${await p.run(SCENES[i], `${p.id}-scene${i + 1}`)}\n`);
}
process.stdout.write(`${budgetLine()}\n`);
