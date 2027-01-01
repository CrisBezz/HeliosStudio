# Helios Studio

**Release:** 0.1.8

**Live app:** [https://crisbezz.github.io/HeliosStudio/](https://crisbezz.github.io/HeliosStudio/)

Real-time GPU path tracing and interactive PBR lighting preview studio for 3D modeling workflows on iPad and desktop browsers.

## 0.1.8 — material studio and portable rendering
- Poly Haven searchable full-set downloads, local Material Maker-inspired procedural generator (ten editable presets, 1K/2K map sets), and reviewed Material Maker / PBR texture ZIP or multi-image import.
- Reusable material ZIP downloads contain exact prepared PNGs and BoxLab-compatible material factors; import again from Files without browser-cache dependence.
- Smart Wear: geometry-aware convex edge, cavity, self-AO and dust, private preview and 1K baked color/roughness/metalness; unique UVs and neutral placement required. Other maps retained.
- Portable render setup files store matching-scene camera, lighting, material controls and render settings. Load the original mesh/model and identical image maps first; model/map data are not embedded. BoxLab-compatible lighting-only files can move between the apps.
- Renderer remains bounded (eight custom textured materials, 1024px internal maps, 512px emission); 2K source material sets retained in the downloadable ZIP. No arbitrary Material Maker .ptex graph execution.

## 0.1.7 — BoxLab renderer parity
- Seven PBR slots: Color, Normal, Roughness, Metalness, Emissive, Opacity and Height. Supported GLB factors/packed maps, independent map uploads and scalar controls. Accept 2K source textures (bounded internal 1024px, 512px emissive; eight custom material slots).
- Upload 8/16-bit grayscale Height PNG separately, up to 2048×2048, with bounded actual displacement (65,536 triangles); adjust and Apply, zero restores the original render mesh. Original file untouched.
- Compact right dock in landscape, portrait bottom dock, improved tab scrolling and map-adjacent strength controls.
- Exact sized ray-traced PNG output (draft through HD landscape or portrait), cancel and explicit Save PNG. Original Live PBR, Split and capture remain.

## Features

- **WebGL2 GPU Path Tracer**: Interactive BVH-accelerated Monte Carlo path tracer with progressive sample accumulation, joint-bilateral denoiser, ACES filmic tone mapping, and multiple lighting environments (`Studio`, `Golden Hour`, `Architectural Loft`, `Cornell Box`, `Obsidian`).
- **Live PBR & Split Comparison Modes**: Switch between real-time Three.js PBR viewport, progressive Ray Trace mode, and interactive Split wipe comparison.
- **3D Studio Light Rig**: Up to 4 independent studio lights with azimuth/elevation/distance controls, soft area light radius, Kelvin color temperature or custom hex tint, and 3D transform gizmos.
- **PBR Texture Maps & Custom Model Import**:
  - Built-in procedural PBR material presets (`Brushed Grain`, `Carbon Weave`, `Vulcanite Grip`, `Guilloché Dial`, `Board Concrete`, `Cedar Timber`, `Honed Marble`) with Albedo, Tangent Normal, and Roughness maps.
  - Twenty-eight physical material presets, including metals, glass, woods, stone, brick, terrazzo, ceramic tile, plaster, concrete, and weathered steel, shown in a graphical preview grid.
  - Import `.glb`, `.gltf`, `.obj`, and `.stl` models or upload custom PBR texture maps per surface, with automatic 3D UV seam feathering and atlas gutter dilation.
- **iPad-Ready Touch Viewport**: Responsive touch orbit/dolly/pan gestures, tap-to-inspect materials and lights, camera presets, Clay shading mode, turntable preview, and PNG snapshot export.

## Local Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

Helios Studio is built and published from this repository. Pushes to `main` run
the GitHub Actions Pages workflow; local development and `npm run build` use `/`,
while the Pages workflow builds with `/HeliosStudio/` as the asset base.

## Scripts

- `npm run dev` — Start the Vite development server on port 3000
- `npm run build` — Build the production bundle into `dist/`
- `npm run preview` — Preview the production build locally
- `npm run lint` — Type-check with TypeScript (`tsc --noEmit`)
