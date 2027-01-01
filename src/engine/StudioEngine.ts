import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildSceneBVH, BVHBuildResult } from './bvh';
import { buildBuiltinProject, BuiltProject, importModelFromFile, disposeProjectMeshes, syncThreeMaterials } from './models';
import { GPUPathTracer } from './pathTracer';
import { CUSTOM_LAYER_OFFSET, PbrTextureManager, PRESET_TO_LAYER } from './textures';
import { analyzeGeometriesUV } from './uvCleanup';
import { HeightSession } from './height-session';
import { decodeNomadHeightPNG } from './height-png.js';
import { previewHeight } from './displacement';
import {
  BuiltinProjectId,
  CameraPreset,
  EnvironmentPreset,
  MaterialSpec,
  RayTracerSettings,
  RenderMode,
  RenderStats,
  StudioLight,
  MaterialMapSlot,
  TextureSlot,
} from '../types/studio';
import { CAMERA_PRESETS } from '../data/presets';
import { lightingSetupText, parseLightingSetup, lightingSetupPatch, renderSetupText, parseRenderSetup, setupMaterial, matchingMaterialPatch, sha256, isSelfContainedSetupSource, MAP_FLAGS, RenderSetup } from './render-setup';
import { cartesianToSpherical, kelvinToRgb, sphericalToCartesian } from '../utils/color';

// Pre-allocated math helpers (zero GC inside animation loop)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _ndc = new THREE.Vector2();

export interface StudioEngineCallbacks {
  onStats: (stats: RenderStats) => void;
  onSelectMaterial: (materialId: string, partName: string) => void;
  onSelectLight: (lightId: string) => void;
  onLightMoved: (lightId: string, azimuth: number, elevation: number, distance: number) => void;
  onContextLost: (lost: boolean) => void;
}

export class StudioEngine {
  private container: HTMLElement;
  private callbacks: StudioEngineCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private transformControls: TransformControls;
  private transformHelper: THREE.Object3D;
  private textureManager: PbrTextureManager;
  private readonly pendingTextureUploads = new Map<string, { layer: number }>();
  private importRequest?: object;
  private setupSceneIdentity?: string;
  private height = new HeightSession();
  private heightRequests = new Map<string, object>();
  private batchRequests = new Map<string, object>();
  private materialLayerMap = new Map<string, number>();
  private pathTracer: GPUPathTracer;
  private raycaster = new THREE.Raycaster();

  public readonly isSoftwareGl: boolean;

  private projectRoot = new THREE.Group();
  private currentProject: BuiltProject | null = null;
  private bvhResult: BVHBuildResult | null = null;

  // Stage & lighting rig in Three.js PBR scene
  private floorMesh: THREE.Mesh;
  private gridHelper: THREE.PolarGridHelper;
  private hemiLight: THREE.HemisphereLight;
  private threeLights = new Map<string, THREE.PointLight | THREE.DirectionalLight>();
  private lightOrbMap = new Map<string, THREE.Group>();
  private gizmosGroup = new THREE.Group();

  // State refs synced from React
  private renderMode: RenderMode = 'raytrace';
  private splitRatio = 0.5;
  private lights: StudioLight[] = [];
  private materials: MaterialSpec[] = [];
  private settings: RayTracerSettings;
  private selectedLightId: string | null = null;
  private turntable = false;

  // Camera transition targets
  private camTransitionActive = false;
  private targetCamPos = new THREE.Vector3();
  private targetLookAt = new THREE.Vector3();
  private targetFov = 38;

  // Interaction & loop state
  private isInteracting = false;
  private interactionCooldownTimer = 0;
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private lastStatsTime = 0;
  private lastFrameTime = performance.now();
  private disposed = false;
  private initialized = false;
  private sizedJob?: {cancelled:boolean};

  // Pointer tap discrimination
  private pointerDownPos = { x: 0, y: 0 };

  private envTexture: THREE.Texture | null = null;

  constructor(
    container: HTMLElement,
    initialLights: StudioLight[],
    initialSettings: RayTracerSettings,
    callbacks: StudioEngineCallbacks,
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.lights = initialLights;
    this.settings = initialSettings;

    this.isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = initialSettings.exposure;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0c0e12');
    this.scene.fog = new THREE.FogExp2('#0c0e12', 0.045);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    const hero = CAMERA_PRESETS.hero;
    this.camera = new THREE.PerspectiveCamera(hero.fov, width / height, 0.08, 60);
    this.camera.position.set(...hero.position);
    this.targetCamPos.copy(this.camera.position);
    this.targetLookAt.set(...hero.target);
    this.targetFov = hero.fov;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(...hero.target);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.9;
    this.controls.maxDistance = 9.5;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.75;
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

    this.controls.addEventListener('start', () => {
      this.cancelSizedRender();
      this.camTransitionActive = false;
      this.setInteracting(true);
    });
    this.controls.addEventListener('change', () => {
      if (this.isInteracting || this.camTransitionActive) {
        this.pathTracer.resetAccumulation();
      }
      this.requestDraw();
    });
    this.controls.addEventListener('end', () => {
      this.scheduleInteractionSettle();
    });

    // Studio floor + subtle polar calibration ring
    const floorGeom = new THREE.CircleGeometry(14, 64);
    floorGeom.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#17191e',
      roughness: 0.55,
      metalness: 0.08,
    });
    this.floorMesh = new THREE.Mesh(floorGeom, floorMat);
    this.floorMesh.receiveShadow = true;
    this.floorMesh.userData.excludeFromRaytracer = true;
    this.scene.add(this.floorMesh);

    this.gridHelper = new THREE.PolarGridHelper(2.2, 12, 4, 64, 0x2f3540, 0x232730);
    this.gridHelper.position.y = 0.002;
    const gridMat = this.gridHelper.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.4;
    this.gridHelper.userData.excludeFromRaytracer = true;
    this.scene.add(this.gridHelper);

    this.hemiLight = new THREE.HemisphereLight('#bfd4f2', '#26211c', 0.55);
    this.scene.add(this.hemiLight);

    this.scene.add(this.projectRoot);
    this.scene.add(this.gizmosGroup);

    // TransformControls for dragging studio lights directly in 3D space
    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setSize(0.85);
    this.transformControls.setMode('translate');
    this.transformHelper = this.transformControls.getHelper();
    this.transformHelper.userData.excludeFromRaytracer = true;
    this.scene.add(this.transformHelper);

    this.transformControls.addEventListener('dragging-changed', (ev) => {
      const dragging = Boolean(ev.value);
      this.controls.enabled = !dragging;
      if (dragging) {
        this.setInteracting(true);
      } else {
        this.scheduleInteractionSettle();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      if (!this.selectedLightId) return;
      const orbGroup = this.lightOrbMap.get(this.selectedLightId);
      if (!orbGroup) return;
      // Keep light above floor
      if (orbGroup.position.y < 0.25) orbGroup.position.y = 0.25;
      const { azimuth, elevation, distance } = cartesianToSpherical(
        orbGroup.position.x,
        orbGroup.position.y,
        orbGroup.position.z,
      );
      this.callbacks.onLightMoved(this.selectedLightId, azimuth, Math.max(6,Math.min(85,elevation)), Math.max(.1,Math.min(100,distance)));
      this.pathTracer.resetAccumulation();
      this.requestDraw();
    });

    this.textureManager = new PbrTextureManager(this.renderer.capabilities.getMaxAnisotropy());
    this.pathTracer = new GPUPathTracer(this.renderer);
    this.pathTracer.setTextureArrays(this.textureManager);
    this.applyEnvironment(initialSettings.environment, initialSettings.envIntensity);
    this.setupLights(initialLights);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('resize', this.handleResize);

    // Load default project
    this.loadBuiltinProject('chronograph');
    this.initialized = true;
    this.handleResize();
    this.requestDraw();
  }

  private handleContextLost = (e: Event) => {
    this.cancelSizedRender();
    e.preventDefault();
    this.callbacks.onContextLost(true);
  };

  private handleContextRestored = () => {
    this.callbacks.onContextLost(false);
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  };

  private setupLights(lights: StudioLight[]) {
    for (const l of this.threeLights.values()) {
      this.scene.remove(l);
    }
    this.threeLights.clear();
    this.gizmosGroup.clear();
    this.lightOrbMap.clear();

    const orbGeom = new THREE.SphereGeometry(0.11, 20, 16);
    const ringGeom = new THREE.RingGeometry(0.145, 0.175, 28);

    lights.forEach((light, index) => {
      const isKey = index === 0;
      const threeLight = isKey
        ? new THREE.DirectionalLight('#ffffff', 2.4)
        : new THREE.PointLight('#ffffff', 12, 16, 1.8);

      if (threeLight instanceof THREE.DirectionalLight) {
        threeLight.castShadow = !this.isSoftwareGl;
        threeLight.shadow.mapSize.set(1024, 1024);
        threeLight.shadow.camera.near = 0.5;
        threeLight.shadow.camera.far = 16;
        const d = 2.4;
        threeLight.shadow.camera.left = -d;
        threeLight.shadow.camera.right = d;
        threeLight.shadow.camera.top = d;
        threeLight.shadow.camera.bottom = -d;
        threeLight.shadow.bias = -0.0004;
        threeLight.shadow.normalBias = 0.02;
        this.scene.add(threeLight.target);
      }

      this.scene.add(threeLight);
      this.threeLights.set(light.id, threeLight);

      // Interactive orb handle for tap-to-select & drag
      const orbGroup = new THREE.Group();
      orbGroup.name = `light_handle_${light.id}`;
      const orbMat = new THREE.MeshBasicMaterial({ color: '#ffdf9e' });
      const orbMesh = new THREE.Mesh(orbGeom, orbMat);
      orbMesh.userData.lightId = light.id;
      orbMesh.userData.excludeFromRaytracer = true;

      const ringMat = new THREE.MeshBasicMaterial({
        color: '#f59e0b',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75,
      });
      const ringMesh = new THREE.Mesh(ringGeom, ringMat);
      ringMesh.userData.lightId = light.id;
      ringMesh.userData.excludeFromRaytracer = true;

      // Subtle ray line toward origin
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, -0.35, 0),
      ]);
      const lineMat = new THREE.LineBasicMaterial({
        color: '#f59e0b',
        transparent: true,
        opacity: 0.35,
      });
      const pointerLine = new THREE.Line(lineGeo, lineMat);
      pointerLine.userData.excludeFromRaytracer = true;

      orbGroup.add(orbMesh);
      orbGroup.add(ringMesh);
      orbGroup.add(pointerLine);
      orbGroup.userData.orbMat = orbMat;
      orbGroup.userData.ringMesh = ringMesh;
      orbGroup.userData.pointerLine = pointerLine;

      this.gizmosGroup.add(orbGroup);
      this.lightOrbMap.set(light.id, orbGroup);
    });

    this.syncLights(lights);
  }

  public syncLights(lights: StudioLight[]) {
    this.cancelSizedRender();
    this.lights = lights;
    for (const l of lights) {
      const [x, y, z] = sphericalToCartesian(l.azimuth, l.elevation, l.distance);
      let r = 1,
        g = 1,
        b = 1;
      if (l.useKelvin) {
        [r, g, b] = kelvinToRgb(l.kelvin);
      } else {
        const c = new THREE.Color(l.color);
        r = c.r;
        g = c.g;
        b = c.b;
      }

      const tl = this.threeLights.get(l.id);
      if (tl) {
        tl.position.set(x, y, z);
        tl.color.setRGB(r, g, b);
        tl.visible = l.enabled;
        if (tl instanceof THREE.DirectionalLight) {
          tl.intensity = l.intensity * 0.13;
        } else {
          tl.intensity = l.intensity * 1.15;
        }
      }

      const orbGroup = this.lightOrbMap.get(l.id);
      if (orbGroup) {
        orbGroup.position.set(x, y, z);
        orbGroup.visible = l.enabled;
        const orbMat = orbGroup.userData.orbMat as THREE.MeshBasicMaterial;
        orbMat.color.setRGB(r, g, b);

        const ringMesh = orbGroup.userData.ringMesh as THREE.Mesh;
        ringMesh.lookAt(this.camera.position);
        const isSel = l.id === this.selectedLightId;
        ringMesh.scale.setScalar(isSel ? 1.35 : 0.9);
        (ringMesh.material as THREE.MeshBasicMaterial).opacity = isSel ? 0.95 : 0.35;

        const pointerLine = orbGroup.userData.pointerLine as THREE.Line;
        const posAttr = pointerLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        _vec3A.set(-x, -y + 0.5, -z).normalize().multiplyScalar(0.55);
        posAttr.setXYZ(1, _vec3A.x, _vec3A.y, _vec3A.z);
        posAttr.needsUpdate = true;
      }
    }

    this.pathTracer.resetAccumulation();
    this.requestDraw();
  }

  public setSelectedLight(lightId: string | null) {
    this.selectedLightId = lightId;
    if (lightId && this.settings.showLightGizmos && this.renderMode !== 'raytrace') {
      const orb = this.lightOrbMap.get(lightId);
      if (orb && orb.visible) {
        this.transformControls.attach(orb);
        this.transformHelper.visible = true;
      } else {
        this.transformControls.detach();
        this.transformHelper.visible = false;
      }
    } else {
      this.transformControls.detach();
      this.transformHelper.visible = false;
    }
    this.syncLights(this.lights);
  }

  public setRenderMode(mode: RenderMode) {
    this.cancelSizedRender();
    this.renderMode = mode;
    this.gizmosGroup.visible = this.settings.showLightGizmos && mode !== 'raytrace';
    this.setSelectedLight(this.selectedLightId);
    if (mode !== 'pbr') {
      this.pathTracer.resetAccumulation();
    }
    this.requestDraw();
  }

  public setSplitRatio(ratio: number) {
    this.splitRatio = Math.max(0.08, Math.min(0.92, ratio));
    this.requestDraw();
  }

  public setTurntable(enabled: boolean) {
    this.cancelSizedRender();
    this.turntable = enabled;
    if (enabled) {
      this.requestDraw();
    }
  }

  public updateSettings(next: RayTracerSettings) {
    this.cancelSizedRender();
    const needsReset =
      next.maxBounces !== this.settings.maxBounces ||
      next.clayMode !== this.settings.clayMode ||
      next.environment !== this.settings.environment ||
      next.envIntensity !== this.settings.envIntensity ||
      next.interactiveScale !== this.settings.interactiveScale;

    this.settings = next;
    this.renderer.toneMappingExposure = next.exposure;
    this.applyEnvironment(next.environment, next.envIntensity);

    if (this.currentProject) {
      syncThreeMaterials(
        this.currentProject.meshMap,
        this.materials,
        next.clayMode,
        this.isSoftwareGl,
        this.textureManager,
        this.materialLayerMap,
      );
    }

    this.gizmosGroup.visible = next.showLightGizmos && this.renderMode !== 'raytrace';
    this.setSelectedLight(this.selectedLightId);

    if (needsReset) {
      this.updatePathTracerResolution();
      this.pathTracer.resetAccumulation();
    }
    this.requestDraw();
  }

  private applyEnvironment(env: EnvironmentPreset, intensity: number) {
    const floorMat = this.floorMesh.material as THREE.MeshStandardMaterial;
    switch (env) {
      case 'golden':
        this.scene.background = new THREE.Color('#1c1410');
        (this.scene.fog as THREE.FogExp2).color.set('#1c1410');
        this.hemiLight.color.set('#ffd09b');
        this.hemiLight.groundColor.set('#281c16');
        floorMat.color.set('#241d18');
        break;
      case 'loft':
        this.scene.background = new THREE.Color('#181d24');
        (this.scene.fog as THREE.FogExp2).color.set('#181d24');
        this.hemiLight.color.set('#dbeafe');
        this.hemiLight.groundColor.set('#22262e');
        floorMat.color.set('#1e222a');
        break;
      case 'cornell':
        this.scene.background = new THREE.Color('#1a1816');
        (this.scene.fog as THREE.FogExp2).color.set('#1a1816');
        this.hemiLight.color.set('#f5efe6');
        this.hemiLight.groundColor.set('#382b24');
        floorMat.color.set('#4c4944');
        break;
      case 'obsidian':
        this.scene.background = new THREE.Color('#07080a');
        (this.scene.fog as THREE.FogExp2).color.set('#07080a');
        this.hemiLight.color.set('#4c5563');
        this.hemiLight.groundColor.set('#090a0d');
        floorMat.color.set('#0b0c10');
        break;
      case 'studio':
      default:
        this.scene.background = new THREE.Color('#0c0e12');
        (this.scene.fog as THREE.FogExp2).color.set('#0c0e12');
        this.hemiLight.color.set('#bfd4f2');
        this.hemiLight.groundColor.set('#1c1917');
        floorMat.color.set('#17191e');
        break;
    }
    this.hemiLight.intensity = 0.55 * intensity;
    this.scene.environmentIntensity = intensity;
  }

  public getProjectIdentity() {
    return this.currentProject;
  }

  public getMaterials(): MaterialSpec[] {
    return this.materials;
  }

  // Portable render settings never serialize private image data or geometry.
  public saveLightingText(): string {
    this.assertSetupReady(false);
    return lightingSetupText({lights:this.lights,settings:this.settings});
  }

  public openLightingText(text:string) {
    this.assertSetupReady(false);
    const patch=lightingSetupPatch({lights:this.lights},parseLightingSetup(text));
    const settings={...this.settings,...patch.settings} as RayTracerSettings;
    const lights=patch.lights as StudioLight[];
    this.syncLights(lights);
    this.updateSettings(settings);
    return {lights,settings};
  }

  private assertSetupReady(full=true) {
    if(this.disposed||this.sizedJob||this.importRequest||this.pendingTextureUploads.size||this.heightRequests.size||this.batchRequests?.size)throw Error('Wait for the current render, import or map upload.');
    if(full&&(!this.currentProject||!this.setupSceneIdentity))throw Error('Use a built-in scene or reimport the original GLB, OBJ or STL for a full render setup.');
    if(full&&(this.camTransitionActive||this.turntable||this.isInteracting))throw Error('Wait for the camera to settle; stop turntable first.');
  }

  private async setupMapSignatures() {
    this.assertSetupReady();
    const project=this.currentProject,materials=this.materials,manager=this.textureManager,fields=this.height.fields;
    const settings=this.settings,lights=this.lights,identity=this.setupSceneIdentity,layerMap=this.materialLayerMap;
    const mode=this.renderMode,split=this.splitRatio;
    const signatures=new Map<string,string>(),heights=new Set<string>();
    const hashSlice=async(texture:THREE.DataArrayTexture,slice:number)=>{
      const {data,width,height,depth}=texture.image;
      if(!data||slice<0||slice>=depth)throw Error('A material map is not available.');
      const len=data.byteLength/depth;
      const bytes=new Uint8Array(data.buffer,data.byteOffset+slice*len,len);
      return `${width}x${height}:${await sha256(bytes)}`;
    };
    for(const m of materials) {
      const parts:string[]=[];
      if(MAP_FLAGS.some(k=>m[k])){
        const layer=layerMap.get(m.id);
        if(layer===undefined||layer<CUSTOM_LAYER_OFFSET)throw Error('A material map is not available for '+m.name+'.');
        const {slice,modeFlag}=manager.getLayerShaderInfo(layer);
        parts.push('mode:'+modeFlag,await hashSlice(manager.customAlbedoArray,slice),await hashSlice(manager.customNormalArray,slice),await hashSlice(manager.customRoughMetalArray,slice));
        if(m.hasCustomEmissive)parts.push(await hashSlice(manager.customEmissiveArray,slice));
      }
      if(m.displacementPreview){
        const field=fields.get(m.id);if(!field)throw Error('Height map is not available for '+m.name+'.');
        heights.add(m.id);
        parts.push(`height:${field.width}x${field.height}:${field.bitDepth}:${await sha256(new Uint8Array(field.samples.buffer,field.samples.byteOffset,field.samples.byteLength))}`);
      }
      signatures.set(m.id,parts.length?await sha256(new TextEncoder().encode(parts.join('|'))):'none');
    }
    this.assertSetupReady();
    if(project!==this.currentProject||materials!==this.materials||manager!==this.textureManager||fields!==this.height.fields||settings!==this.settings||lights!==this.lights||identity!==this.setupSceneIdentity||layerMap!==this.materialLayerMap||mode!==this.renderMode||split!==this.splitRatio)throw Error('The scene changed during setup verification. Try again.');
    return {signatures,heights};
  }

  public async saveRenderSetupText(renderSize:string):Promise<string> {
    this.assertSetupReady();
    const {signatures,heights}=await this.setupMapSignatures();
    const camera={position:this.camera.position.toArray(),target:this.controls.target.toArray(),up:this.camera.up.toArray(),fov:this.camera.fov,zoom:this.camera.zoom};
    return renderSetupText({scene:this.setupSceneIdentity!,lights:this.lights,settings:this.settings,camera,materials:this.materials.map(m=>setupMaterial(m,signatures.get(m.id)!,heights.has(m.id))),renderMode:this.renderMode,splitRatio:this.splitRatio,renderSize});
  }

  public async openRenderSetupText(text:string):Promise<Omit<RenderSetup,'materials'> & {materials:MaterialSpec[]}> {
    this.assertSetupReady();
    const setup=parseRenderSetup(text);
    if(setup.scene!==this.setupSceneIdentity)throw Error('Load the matching original scene before opening its render setup.');
    const {signatures,heights}=await this.setupMapSignatures();
    const materials=matchingMaterialPatch(this.materials,setup.materials,signatures,heights);
    const lights=lightingSetupPatch({lights:this.lights},setup).lights as StudioLight[];
    // All matching and bounds checks finish before mutation. Height owner builds
    // a complete candidate BVH before committing, so apply materials first.
    this.updateMaterials(materials);
    this.syncLights(lights);
    this.updateSettings(setup.settings);
    this.setRenderMode(setup.renderMode);
    this.setSplitRatio(setup.splitRatio);
    this.setTurntable(false);
    this.camTransitionActive=false;
    this.targetCamPos.fromArray(setup.camera.position);
    this.targetLookAt.fromArray(setup.camera.target);
    this.targetFov=setup.camera.fov;
    // Flush any residual orbit damping at the old viewpoint, then install the
    // exact saved transform. Subsequent updates must not drift the saved camera.
    const damping=this.controls.enableDamping;
    this.controls.enableDamping=false;
    this.controls.update();
    this.camera.position.copy(this.targetCamPos);
    this.camera.up.fromArray(setup.camera.up);
    this.controls.target.copy(this.targetLookAt);
    this.camera.fov=setup.camera.fov;this.camera.zoom=setup.camera.zoom;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.controls.enableDamping=damping;
    this.pathTracer.resetAccumulation();this.requestDraw();
    return {...setup,lights,materials:this.materials};
  }

  public getMaterialMapPreview(materialId: string, slot: MaterialMapSlot): string | null {
    const material = this.materials.find((item) => item.id === materialId);
    const layer = this.materialLayerMap.get(materialId)
      ?? PRESET_TO_LAYER[material?.texturePreset ?? 'none']
      ?? 0;
    if(slot==='displacement')return material?.displacementPreview??null;
    if(slot==='emissive'&&!material?.hasCustomEmissive)return null;
    return this.textureManager.getMapPreviewDataUrl(layer, slot);
  }

  public loadBuiltinProject(id: BuiltinProjectId): MaterialSpec[] {
    this.cancelSizedRender();
    this.batchRequests?.clear();
    this.importRequest = undefined;
    this.pendingTextureUploads.clear();
    this.textureManager.resetCustomCounter();
    this.materialLayerMap.clear();
    const built = buildBuiltinProject(id, this.isSoftwareGl);
    for (const mat of built.materials) {
      this.materialLayerMap.set(mat.id, PRESET_TO_LAYER[mat.texturePreset] ?? 0);
    }
    this.installBuiltProject(built);
    this.setupSceneIdentity = `builtin:${id}:1`;
    return built.materials;
  }

  public async loadCustomFile(file: File): Promise<MaterialSpec[]> {
    this.cancelSizedRender();
    this.batchRequests?.clear();
    if (this.disposed) throw new Error('Import cancelled: studio closed.');
    const request = {};
    this.importRequest = request;
    const isCurrent = () => !this.disposed && this.importRequest === request;
    const layerMap = new Map<string, number>();
    let textureManager: PbrTextureManager | undefined;
    let built: BuiltProject;
    let setupIdentity: string | undefined;
    // The actual bytes consumed by the importer are fingerprinted once. External
    // glTF dependencies are not guaranteed by the JSON file, so only GLB/OBJ/STL
    // can be used for full setups. Lighting files remain available for every scene.
    const source = {name:file.name,arrayBuffer:async()=>{
      const buffer=await file.arrayBuffer();
      if (isSelfContainedSetupSource(file.name,buffer)) {
        try{setupIdentity='sha256:'+await sha256(buffer);}catch{/* Import works without secure fingerprinting. */}
      }
      return buffer;
    }} as File;
    try {
      built = await importModelFromFile(source, this.isSoftwareGl, undefined, layerMap, {
        isCurrent,
        getTextureManager: () => textureManager = new PbrTextureManager(this.renderer.capabilities.getMaxAnisotropy()),
      });
      if (!isCurrent() || !textureManager) {
        disposeProjectMeshes(built.group);
        throw new DOMException('Import cancelled: project selection changed.', 'AbortError');
      }
    } catch (error) {
      textureManager?.dispose();
      if (!isCurrent()) throw new DOMException('Import cancelled: project selection changed.', 'AbortError');
      throw error;
    } finally {
      if (this.importRequest === request) this.importRequest = undefined;
    }
    const previousManager = this.textureManager;
    this.textureManager = textureManager;
    this.materialLayerMap = layerMap;
    this.pendingTextureUploads.clear();
    this.installBuiltProject(built);
    this.setupSceneIdentity = setupIdentity;
    previousManager.dispose();
    return built.materials;
  }

  private installBuiltProject(built: BuiltProject) {
    this.height?.restore(); this.heightRequests?.clear(); this.batchRequests?.clear();
    disposeProjectMeshes(this.projectRoot);
    this.projectRoot.clear();

    this.currentProject = built;
    this.materials = built.materials;
    this.projectRoot.add(built.group);

    syncThreeMaterials(
      built.meshMap,
      this.materials,
      this.settings.clayMode,
      this.isSoftwareGl,
      this.textureManager,
      this.materialLayerMap,
    );

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bvhResult = buildSceneBVH(this.projectRoot);
    this.pathTracer.setBVH(this.bvhResult);
    this.pathTracer.setTextureArrays(this.textureManager);
    this.pathTracer.syncMaterials(this.materials, this.materialLayerMap, this.textureManager);
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  }

  public cancelMaterialTextureUpload(id: string) {
    this.heightRequests?.delete(id);
    this.batchRequests?.delete(id);
    const pending = this.pendingTextureUploads.get(id);
    if (!pending) return;
    this.pendingTextureUploads.delete(id);
    if (this.materialLayerMap.get(id) !== pending.layer) {
      this.textureManager.releaseCustomLayer(pending.layer);
    }
  }

  public updateMaterials(materials: MaterialSpec[]) {
    this.cancelSizedRender();
    for(const id of this.batchRequests?.keys()??[]){
      if(materials.find(m=>m.id===id)!==this.materials.find(m=>m.id===id))this.batchRequests.delete(id);
    }
    // Resolve geometry against the immutable source; update ray BVH only after a
    // complete candidate is valid. No accumulation restart can expose half a mesh.
    if(this.currentProject&&this.height?.fields.size) {
      const keys=['displacementStrength','displacementMidpoint','displacementPreview','uvScale','uvScaleX','uvScaleY','uvOffsetX','uvOffsetY','uvRotation'] as const;
      const changed=[...this.height.fields.keys()].some(id=>{
        const before=this.materials.find(m=>m.id===id),after=materials.find(m=>m.id===id);
        return !after || keys.some(k=>before?.[k]!==after[k]);
      });
      if(changed){this.bvhResult=this.height.update(this.currentProject,this.projectRoot,materials);this.pathTracer.setBVH(this.bvhResult);}
    }
    const retainedIds = new Set(materials.map((material) => material.id));
    for (const [id, layer] of this.materialLayerMap) {
      if (!retainedIds.has(id)) {
        this.textureManager.releaseCustomLayer(layer);
        this.materialLayerMap.delete(id);
      }
    }
    for (const id of this.heightRequests?.keys() ?? []) { if(!retainedIds.has(id)) this.heightRequests.delete(id); }
    for (const id of this.pendingTextureUploads.keys()) {
      if (!retainedIds.has(id)) this.cancelMaterialTextureUpload(id);
    }
    let threeMapsChanged = false;
    for (const spec of materials) {
      const prev = this.materials.find((m) => m.id === spec.id);
      if (!prev
        || prev.texturePreset !== spec.texturePreset
        || prev.uvScale !== spec.uvScale
        || prev.uvScaleX !== spec.uvScaleX
        || prev.uvScaleY !== spec.uvScaleY
        || prev.uvOffsetX !== spec.uvOffsetX
        || prev.uvOffsetY !== spec.uvOffsetY
        || prev.uvRotation !== spec.uvRotation) {
        threeMapsChanged = true;
      }
      const hasCustom = Boolean(spec.hasCustomAlbedo || spec.hasCustomNormal || spec.hasCustomRoughness || spec.hasCustomMetalness || spec.hasCustomEmissive || spec.hasCustomOpacity);
      if (!hasCustom || (prev && prev.texturePreset !== spec.texturePreset)) {
        const layer = this.materialLayerMap.get(spec.id);
        if (layer !== undefined) this.textureManager.releaseCustomLayer(layer);
        if (prev?.texturePreset !== spec.texturePreset || prev?.hasCustomAlbedo || prev?.hasCustomNormal || prev?.hasCustomRoughness || prev?.hasCustomMetalness || prev?.hasCustomEmissive || prev?.hasCustomOpacity) {
          this.cancelMaterialTextureUpload(spec.id);
        }
        this.materialLayerMap.set(spec.id, PRESET_TO_LAYER[spec.texturePreset] ?? 0);
      }
    }
    if (threeMapsChanged) this.textureManager.clearThreeMapsCache();
    this.materials = materials;
    if (this.currentProject) {
      syncThreeMaterials(
        this.currentProject.meshMap,
        materials,
        this.settings.clayMode,
        this.isSoftwareGl,
        this.textureManager,
        this.materialLayerMap,
      );
    }
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  }

  // Complete source material is staged in a single CPU layer. All decoded
  // maps and Height must succeed before publishing anything to the selected material.
  public async applyMaterialSet(materialId:string,set:{
    name:string, maps:Partial<Record<MaterialMapSlot,File>>,
    factors?:{color?:string,roughness?:number,metalness?:number,normal?:number,emissive?:number,opacity?:number,displacement?:number,displacementMid?:number},
    signal?:AbortSignal
  },merge=false){
    this.cancelSizedRender();
    const spec=this.materials.find(m=>m.id===materialId),project=this.currentProject,manager=this.textureManager;
    if(!spec||!project||this.disposed)throw Error('Material no longer exists.');
    if(this.importRequest)throw Error('Wait for the new project to finish loading.');
    if(this.pendingTextureUploads.has(materialId)||this.heightRequests.has(materialId)||this.batchRequests.has(materialId))throw Error('Wait for the current material operation.');
    const entries=Object.entries(set.maps).filter(([,f])=>!!f);
    if(!entries.length||entries.some(([slot])=>!['albedo','normal','roughness','metalness','emissive','opacity','displacement'].includes(slot)))throw Error('No supported material maps.');
    if(entries.reduce((n,[,f])=>n+f!.size,0)>24*1024*1024)throw Error('Material set exceeds 24 MiB.');
    const f=set.factors??{};
    const factor=(v:number|undefined,defaultValue:number,max=1,min=0)=>{
      if(v===undefined)return defaultValue;if(!Number.isFinite(v)||v<min||v>max)throw Error('Invalid material factor.');return v;
    };
    const initialLayer=this.materialLayerMap.get(materialId)??0,request={};
    this.batchRequests.set(materialId,request);
    const current=()=>!this.disposed&&!set.signal?.aborted&&this.currentProject===project&&this.textureManager===manager&&this.batchRequests.get(materialId)===request&&this.materials.find(m=>m.id===materialId)===spec;
    const check=()=>{if(!current())throw new DOMException('Material set cancelled.','AbortError');};
    let allocated:number|undefined,committed=false;
    try{
      const meshes=project.meshMap.get(materialId)??[];
      const uvInfo=analyzeGeometriesUV(meshes.map(m=>m.geometry as THREE.BufferGeometry));
      const {displacement,...files}=set.maps;
      const staged=Object.keys(files).length?await manager.stageMaterialMaps(files,merge?initialLayer:0,uvInfo,current):null;
      check();
      let field:import('./displacement').HeightField|undefined;
      if(displacement){if(displacement.size>16*1024*1024)throw Error('Height PNG exceeds 16 MiB.');field=await decodeNomadHeightPNG(new Uint8Array(await displacement.arrayBuffer()),true) as import('./displacement').HeightField;check();}
      const nextSpec:MaterialSpec=merge?{...spec}:{...spec,texturePreset:'none',color:'#ffffff',roughness:1,metalness:0,normalStrength:1,emissiveIntensity:0,emissiveOpacity:1,surfaceOpacity:1,emissiveColor:undefined,importedEmission:false,alphaCutoff:0,transmission:0,ior:1.5,clearcoat:0,uvScale:1,uvScaleX:1,uvScaleY:1,uvOffsetX:0,uvOffsetY:0,uvRotation:0,
        hasCustomAlbedo:false,hasCustomNormal:false,hasCustomRoughness:false,hasCustomMetalness:false,hasCustomEmissive:false,hasCustomOpacity:false,displacementPreview:undefined,displacementStrength:0,displacementMidpoint:.5};
      if(typeof f.color==='string'){if(!/^#[0-9a-f]{6}$/i.test(f.color))throw Error('Invalid material colour.');nextSpec.color=f.color;}
      else if(files.albedo)nextSpec.color='#ffffff';
      nextSpec.sourceName=String(set.name||'Material set').slice(0,80);
      if(files.albedo)nextSpec.hasCustomAlbedo=true;
      if(files.normal){nextSpec.hasCustomNormal=true;nextSpec.normalStrength=factor(f.normal,1,4);}
      if(files.roughness){nextSpec.hasCustomRoughness=true;nextSpec.roughness=factor(f.roughness,1);}
      if(files.metalness){nextSpec.hasCustomMetalness=true;nextSpec.metalness=factor(f.metalness,1);}
      if(files.emissive){nextSpec.hasCustomEmissive=true;nextSpec.importedEmission=true;nextSpec.emissiveColor='#ffffff';nextSpec.emissiveIntensity=factor(f.emissive,1,6);}
      if(files.opacity){nextSpec.hasCustomOpacity=true;nextSpec.surfaceOpacity=factor(f.opacity,1);if(!merge)nextSpec.alphaCutoff=0;}
      if(!merge){
        if(!files.roughness)nextSpec.roughness=factor(f.roughness,.65);
        if(!files.metalness)nextSpec.metalness=factor(f.metalness,0);
        if(!files.opacity)nextSpec.surfaceOpacity=factor(f.opacity,1);
      }
      const fields=new Map(this.height.fields);
      if(field){fields.set(materialId,field);nextSpec.displacementPreview=previewHeight(field);nextSpec.displacementStrength=factor(f.displacement,.25);nextSpec.displacementMidpoint=factor(f.displacementMid,.5);}
      else if(!merge)fields.delete(materialId);
      const next=this.materials.map(m=>m.id===materialId?nextSpec:m);
      let layer=initialLayer;
      if(staged){
        if(layer<CUSTOM_LAYER_OFFSET){allocated=manager.allocateCustomLayer('none',Boolean(uvInfo.isAtlas));layer=allocated;}
        manager.prepareLayerCommit(layer,staged);
      }
      check();
      // No async gap from here until the final publication. Height owner stages
      // its own geometry/BVH and refuses before committing on failure.
      if(field||(!merge&&this.height.fields.has(materialId))){
        this.bvhResult=this.height.update(project,this.projectRoot,next,fields);this.pathTracer.setBVH(this.bvhResult);
      }
      if(staged){
        manager.commitLayerPixels(layer,staged,Boolean(uvInfo.isAtlas));this.materialLayerMap.set(materialId,layer);
      }else if(!merge){manager.releaseCustomLayer(initialLayer);this.materialLayerMap.set(materialId,0);}
      committed=true;this.materials=next;
      syncThreeMaterials(project.meshMap,next,this.settings.clayMode,this.isSoftwareGl,manager,this.materialLayerMap);
      this.pathTracer.setTextureArrays(manager);this.pathTracer.syncMaterials(next,this.materialLayerMap,manager);this.pathTracer.resetAccumulation();this.requestDraw();
    }catch(error){if(allocated!==undefined&&!committed)manager.releaseCustomLayer(allocated);if(!current()&&!committed)throw new DOMException('Material set cancelled.','AbortError');throw error;}
    finally{if(this.batchRequests.get(materialId)===request)this.batchRequests.delete(materialId);}
  }

  public getSmartWearSource(materialId:string){
    const spec=this.materials.find(m=>m.id===materialId),project=this.currentProject;
    if(!spec||!project)throw Error('Choose an active mesh material.');
    if((spec.displacementStrength??0)>0&&spec.displacementPreview)throw Error('Set Height strength to zero before Smart Wear.');
    const placement={scaleX:spec.uvScaleX??spec.uvScale,scaleY:spec.uvScaleY??spec.uvScale,offsetX:spec.uvOffsetX??0,offsetY:spec.uvOffsetY??0,rotation:spec.uvRotation??0};
    if(placement.scaleX!==1||placement.scaleY!==1||placement.offsetX||placement.offsetY||placement.rotation)throw Error('Smart Wear needs identity material placement. Reset mapping first.');
    const layer=this.materialLayerMap.get(materialId)??0,maps:{albedo?:{width:number,height:number,rgba:Uint8Array},roughness?:{width:number,height:number,rgba:Uint8Array},metalness?:{width:number,height:number,rgba:Uint8Array}}={};
    if(layer>0){
      const p=this.textureManager.readLayerPixels(layer);
      maps.albedo={width:p.size,height:p.size,rgba:p.albedo};
      maps.roughness={width:p.size,height:p.size,rgba:p.roughMetal};
      if(spec.hasCustomMetalness)maps.metalness={width:p.size,height:p.size,rgba:p.roughMetal};
    }
    return {meshes:project.meshMap.get(materialId)??[],base:{maps,color:spec.color,roughness:spec.roughness,metalness:spec.metalness,placement},token:spec};
  }

  public async uploadMaterialTexture(
    materialId: string,
    slot: MaterialMapSlot,
    file: File,
  ): Promise<Partial<MaterialSpec>> {
    this.cancelSizedRender();
    const spec = this.materials.find((m) => m.id === materialId);
    if(slot==='displacement'){
      if(!spec||!this.currentProject||this.disposed)throw Error('Material is no longer available.');
      if(this.heightRequests.has(materialId)||this.pendingTextureUploads.has(materialId)||this.batchRequests?.has(materialId))throw Error('Wait for this material texture upload to finish.');
      const request={},project=this.currentProject;
      this.heightRequests.set(materialId,request);
      const valid=()=>!this.disposed&&this.currentProject===project&&this.heightRequests.get(materialId)===request;
      try{
        if(file.size>16*1024*1024)throw Error('Height PNG exceeds 16 MiB.');
        const field=await decodeNomadHeightPNG(new Uint8Array(await file.arrayBuffer()),true) as import('./displacement').HeightField;
        if(!valid())throw new DOMException('Height upload cancelled.','AbortError');
        const latest=this.materials.find(m=>m.id===materialId);if(!latest)throw new DOMException('Height upload cancelled.','AbortError');
        const patch={displacementPreview:previewHeight(field),displacementStrength:latest.displacementStrength??.25};
        const next=this.materials.map(m=>m.id===materialId?{...m,...patch}:m);
        const fields=new Map(this.height.fields);fields.set(materialId,field);
        this.bvhResult=this.height.update(project,this.projectRoot,next,fields);
        this.pathTracer.setBVH(this.bvhResult);this.materials=next;
        this.pathTracer.resetAccumulation();this.requestDraw();return patch;
      }catch(error){if(!valid())throw new DOMException('Height upload cancelled.','AbortError');throw error;}finally{if(valid())this.heightRequests.delete(materialId);}
    }
    const geoms =
      this.currentProject?.meshMap.get(materialId)?.map((m) => m.geometry as THREE.BufferGeometry) ?? [];
    const uvInfo = geoms.length > 0 ? analyzeGeometriesUV(geoms) : undefined;

    if (!spec || this.disposed) throw new Error('Material is no longer available.');
    if (this.pendingTextureUploads.has(materialId)||this.heightRequests?.has(materialId)||this.batchRequests?.has(materialId)) throw new Error('Wait for this material texture upload to finish.');
    const manager = this.textureManager;
    let layer = this.materialLayerMap.get(materialId) ?? 0;
    const newlyAllocated = layer < CUSTOM_LAYER_OFFSET;
    if (newlyAllocated) layer = manager.allocateCustomLayer(spec.texturePreset, Boolean(uvInfo?.isAtlas));
    const request = { layer };
    this.pendingTextureUploads.set(materialId, request);
    const isCurrent = () => !this.disposed && this.textureManager === manager
      && this.pendingTextureUploads.get(materialId) === request;
    try {
      await manager.writeFileToLayer(layer, slot, file, uvInfo, isCurrent);
      if (!isCurrent()) {
        throw new DOMException('Texture upload cancelled.', 'AbortError');
      }
      this.materialLayerMap.set(materialId, layer);
    } catch (error) {
      if (!isCurrent()) throw new DOMException('Texture upload cancelled.', 'AbortError');
      if (newlyAllocated) manager.releaseCustomLayer(layer);
      throw error;
    } finally {
      if (isCurrent()) this.pendingTextureUploads.delete(materialId);
    }
    this.pathTracer.setTextureArrays(this.textureManager);

    const patch: Partial<MaterialSpec> = {};
    if (slot === 'albedo') patch.hasCustomAlbedo = true;
    if (slot === 'normal') {
      patch.hasCustomNormal = true;
      if ((this.materials.find((material) => material.id === materialId)?.normalStrength ?? 1) < 0.05) {
        patch.normalStrength = 1.0;
      }
    }
    if (slot === 'roughness') patch.hasCustomRoughness = true;
    if (slot === 'metalness') {patch.hasCustomMetalness = true;if(spec.metalness===0)patch.metalness=1;}
    if (slot === 'opacity') {patch.hasCustomOpacity = true;patch.alphaCutoff=0;}
    if (slot === 'emissive') {patch.hasCustomEmissive=true;patch.importedEmission=true;patch.emissiveColor='#ffffff';if(spec.emissiveIntensity===0)patch.emissiveIntensity=1;}

    this.materials = this.materials.map((m) => (m.id === materialId ? { ...m, ...patch } : m));
    if (this.currentProject) {
      syncThreeMaterials(
        this.currentProject.meshMap,
        this.materials,
        this.settings.clayMode,
        this.isSoftwareGl,
        this.textureManager,
        this.materialLayerMap,
      );
    }
    this.pathTracer.resetAccumulation();
    this.requestDraw();
    return patch;
  }

  public setCameraPreset(preset: CameraPreset) {
    this.cancelSizedRender();
    const cfg = CAMERA_PRESETS[preset];
    this.targetCamPos.set(...cfg.position);
    this.targetLookAt.set(...cfg.target);
    this.targetFov = cfg.fov;
    this.camTransitionActive = true;
    this.setInteracting(true);
    this.requestDraw();
  }

  public setFov(fov: number) {
    this.cancelSizedRender();
    this.targetFov = fov;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  }

  public restartAccumulation() {
    this.cancelSizedRender();
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  }

  public cancelSizedRender(){if(this.sizedJob)this.sizedJob.cancelled=true;}

  public async renderSizedPng(width:number,height:number,onProgress:(samples:number,target:number)=>void):Promise<string>{
    const approved=['256x256','384x256','512x512','1024x1024','1280x720','720x1280','1920x1080','1080x1920'];
    if(!approved.includes(width+'x'+height))throw Error('Choose a supported render size.');
    if(this.sizedJob||this.importRequest||this.pendingTextureUploads.size||this.heightRequests.size||this.batchRequests.size)throw Error('Wait for the current render, import or map upload.');
    if(this.camTransitionActive||this.turntable||this.isInteracting)throw Error('Wait for the camera to settle; stop turntable first.');
    const job={cancelled:false};this.sizedJob=job;
    const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
    const check=()=>{if(job.cancelled||this.disposed||this.renderer.getContext().isContextLost())throw new DOMException('Render cancelled.','AbortError');};
    try{
      while(this.renderBusy){check();await wait(15);}
      check();
      const camera=this.camera.clone();camera.aspect=width/height;camera.updateProjectionMatrix();camera.updateMatrixWorld(true);
      const settings={...this.settings};const lights=this.lights.map(l=>({...l})),materials=this.materials.map(m=>({...m}));
      this.pathTracer.resize(width,height);this.pathTracer.resetAccumulation();onProgress(0,settings.maxSamples);
      for(let i=0;i<settings.maxSamples;i++){
        check();this.pathTracer.traceSample(camera,lights,materials,settings,false,this.materialLayerMap,this.textureManager);
        // Keep one outstanding sample on a software adapter and let cancellation
        // be processed between samples. Never replace the modelling camera.
        if(this.isSoftwareGl){const gl=this.renderer.getContext() as WebGL2RenderingContext,sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();try{while(sync&&gl.getSyncParameter(sync,gl.SYNC_STATUS)===gl.UNSIGNALED){check();await wait(8);}}finally{if(sync)gl.deleteSync(sync);}}
        onProgress(i+1,settings.maxSamples);await wait(0);
      }
      check();const bytes=this.pathTracer.capturePixels(settings),canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d')!,image=ctx.createImageData(width,height),row=width*4;
      for(let y=0;y<height;y++) image.data.set(bytes.subarray((height-1-y)*row,(height-y)*row),y*row);
      ctx.putImageData(image,0,0);return canvas.toDataURL('image/png');
    }finally{
      if(this.sizedJob===job)this.sizedJob=undefined;
      if(!this.disposed){this.updatePathTracerResolution();this.pathTracer.resetAccumulation();this.requestDraw();}
    }
  }

  public captureSnapshot(): string {
    if(this.sizedJob)throw Error('Wait for the sized render or cancel it first.');
    // Render synchronously into current frame right before toDataURL()
    if (this.renderMode === 'pbr') {
      this.renderer.render(this.scene, this.camera);
    } else if (this.renderMode === 'raytrace') {
      this.pathTracer.displayToScreen(this.settings);
    } else {
      this.renderSplitFrame();
    }
    return this.renderer.domElement.toDataURL('image/png');
  }

  private setInteracting(active: boolean) {
    window.clearTimeout(this.interactionCooldownTimer);
    if (active && !this.isInteracting) {
      this.isInteracting = true;
      this.updatePathTracerResolution();
    }
  }

  private scheduleInteractionSettle() {
    window.clearTimeout(this.interactionCooldownTimer);
    this.interactionCooldownTimer = window.setTimeout(() => {
      if (this.disposed) return;
      this.isInteracting = false;
      this.updatePathTracerResolution();
      this.pathTracer.resetAccumulation();
      this.requestDraw();
    }, 160);
  }

  private updatePathTracerResolution() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const dpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
    const scale = this.isInteracting
      ? this.isSoftwareGl
        ? 0.35
        : this.settings.interactiveScale
      : this.isSoftwareGl
        ? 0.55
        : 1.0;

    this.pathTracer.resize(Math.floor(w * dpr * scale), Math.floor(h * dpr * scale));
  }

  private handleResize = () => {
    this.cancelSizedRender();
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.updatePathTracerResolution();
    this.pathTracer.resetAccumulation();
    this.requestDraw();
  };

  private handlePointerDown = (e: PointerEvent) => {
    this.cancelSizedRender();
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private handlePointerUp = (e: PointerEvent) => {
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    if (dx * dx + dy * dy > 42) return; // Dragged orbit/pan, not a tap

    const rect = this.renderer.domElement.getBoundingClientRect();
    _ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(_ndc, this.camera);

    // First check light orb handles if gizmos are visible
    if (this.gizmosGroup.visible) {
      const lightHits = this.raycaster.intersectObjects(this.gizmosGroup.children, true);
      if (lightHits.length > 0) {
        const lid = lightHits[0].object.userData.lightId as string | undefined;
        if (lid) {
          this.setSelectedLight(lid);
          this.callbacks.onSelectLight(lid);
          return;
        }
      }
    }

    // Check model parts
    const modelHits = this.raycaster.intersectObjects(this.projectRoot.children, true);
    if (modelHits.length > 0) {
      const hitObj = modelHits[0].object;
      const matId = hitObj.userData.materialId as string | undefined;
      const partName = (hitObj.userData.partName as string) || hitObj.name || 'Selected Part';
      if (matId) {
        this.callbacks.onSelectMaterial(matId, partName);
      }
    }
  };

  private renderSplitFrame() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const splitX = Math.floor(size.x * this.splitRatio);

    // Left: PBR Viewport
    this.renderer.setScissorTest(true);
    this.renderer.setScissor(0, 0, splitX, size.y);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setScissorTest(false);

    // Right: GPU Path Tracer
    this.pathTracer.displayToScreen(this.settings, {
      x: splitX,
      y: 0,
      w: Math.max(1, size.x - splitX),
      h: size.y,
    });
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private requestDraw() {
    if (this.disposed || !this.initialized || this.sizedJob) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;

    this.frameId = requestAnimationFrame(() => {
      if (this.disposed) return;
      this.renderDirty = false;
      const now = performance.now();
      const dt = Math.min(0.1, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;

      // Damped camera preset transitions
      if (this.camTransitionActive) {
        const lambda = 9.0;
        this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, this.targetCamPos.x, lambda, dt);
        this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, this.targetCamPos.y, lambda, dt);
        this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, this.targetCamPos.z, lambda, dt);

        this.controls.target.x = THREE.MathUtils.damp(this.controls.target.x, this.targetLookAt.x, lambda, dt);
        this.controls.target.y = THREE.MathUtils.damp(this.controls.target.y, this.targetLookAt.y, lambda, dt);
        this.controls.target.z = THREE.MathUtils.damp(this.controls.target.z, this.targetLookAt.z, lambda, dt);

        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, this.targetFov, lambda, dt);
        this.camera.updateProjectionMatrix();

        const posDist = _vec3A.copy(this.camera.position).distanceTo(this.targetCamPos);
        const tgtDist = _vec3B.copy(this.controls.target).distanceTo(this.targetLookAt);
        if (posDist < 0.008 && tgtDist < 0.008 && Math.abs(this.camera.fov - this.targetFov) < 0.05) {
          this.camera.position.copy(this.targetCamPos);
          this.controls.target.copy(this.targetLookAt);
          this.camera.fov = this.targetFov;
          this.camera.updateProjectionMatrix();
          this.camTransitionActive = false;
          this.scheduleInteractionSettle();
        }
        this.pathTracer.resetAccumulation();
      }

      if (this.turntable && !this.isInteracting && !this.camTransitionActive) {
        const offset = _vec3A.copy(this.camera.position).sub(this.controls.target);
        const angle = dt * 0.35;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const nx = offset.x * cosA - offset.z * sinA;
        const nz = offset.x * sinA + offset.z * cosA;
        offset.x = nx;
        offset.z = nz;
        this.camera.position.copy(this.controls.target).add(offset);
        this.pathTracer.resetAccumulation();
      }

      const controlsChanged = this.controls.update();

      // Keep light ring billboards facing camera
      if (this.gizmosGroup.visible) {
        for (const orbGroup of this.lightOrbMap.values()) {
          const ring = orbGroup.userData.ringMesh as THREE.Mesh;
          ring.lookAt(this.camera.position);
        }
      }

      const tStart = performance.now();
      let continueLoop = this.camTransitionActive || this.turntable || controlsChanged;

      if (this.renderMode === 'pbr') {
        this.renderer.render(this.scene, this.camera);
      } else {
        const samples = this.pathTracer.getSamples();
        const cap = this.isInteracting ? 1 : this.settings.maxSamples;
        if (samples < cap) {
          this.pathTracer.traceSample(
            this.camera,
            this.lights,
            this.materials,
            this.settings,
            this.isInteracting,
            this.materialLayerMap,
            this.textureManager,
          );
          if (this.pathTracer.getSamples() < cap && !this.isInteracting) {
            continueLoop = true;
          }
        }
        if (this.renderMode === 'split') {
          this.renderSplitFrame();
        } else {
          this.pathTracer.displayToScreen(this.settings);
        }
      }

      const frameMs = Math.max(1, Math.round(performance.now() - tStart));

      if (now - this.lastStatsTime > 120 || this.pathTracer.getSamples() <= 2) {
        this.lastStatsTime = now;
        const [rw, rh] = this.pathTracer.getResolution();
        this.callbacks.onStats({
          samples: this.renderMode === 'pbr' ? 1 : this.pathTracer.getSamples(),
          frameTimeMs: frameMs,
          triangles: this.bvhResult?.triangleCount ?? 0,
          bvhNodes: this.bvhResult?.nodeCount ?? 0,
          resolutionLabel: `${rw}×${rh}`,
          isConverged:
            this.renderMode === 'pbr' ||
            (!this.isInteracting && this.pathTracer.getSamples() >= this.settings.maxSamples),
        });
      }

      const done = () => {
        this.renderBusy = false;
        if (this.renderDirty || continueLoop) {
          this.requestDraw();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }

  public dispose() {
    this.cancelSizedRender();
    this.disposed = true;
    this.importRequest = undefined;
    this.pendingTextureUploads.clear();
    this.heightRequests?.clear();this.batchRequests?.clear();this.height?.restore();disposeProjectMeshes(this.projectRoot);
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.clearTimeout(this.interactionCooldownTimer);
    window.removeEventListener('resize', this.handleResize);

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    canvas.removeEventListener('pointerup', this.handlePointerUp);
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    this.controls.dispose();
    this.transformControls.dispose();
    this.pathTracer.dispose();
    this.textureManager.dispose();
    this.envTexture?.dispose();
    this.floorMesh.geometry.dispose();
    (this.floorMesh.material as THREE.Material).dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
