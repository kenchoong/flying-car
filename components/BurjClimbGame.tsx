"use client";

import { Stars } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { RotateCcw, Volume2, VolumeX, Zap } from "lucide-react";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import * as THREE from "three";

type GamePhase = "ready" | "running" | "success" | "falling" | "crashed";
type FallReason = "traction" | "momentum" | null;

type TrackSample = {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  outward: THREE.Vector3;
  angle: number;
};

type PhysicsState = {
  phase: GamePhase;
  height: number;
  speed: number;
  traction: number;
  throttle: number;
  slide: number;
  bestHeight: number;
  fallReason: FallReason;
  fallPosition: THREE.Vector3;
  fallVelocity: THREE.Vector3;
  fallSpin: THREE.Vector3;
};

type HudState = {
  phase: GamePhase;
  height: number;
  speed: number;
  traction: number;
  throttle: number;
  bestHeight: number;
  progress: number;
  fallReason: FallReason;
};

type AudioUpdate = {
  phase: GamePhase;
  speed: number;
  throttle: number;
  traction: number;
  fallSpeed: number;
};

type GameAudio = {
  resume: () => void;
  update: (input: AudioUpdate) => void;
  playCrash: () => void;
  playSuccess: () => void;
  playSlipBurst: () => void;
  setMuted: (muted: boolean) => void;
  dispose: () => void;
};

type GameWorldProps = {
  physicsRef: MutableRefObject<PhysicsState>;
  spaceDownRef: MutableRefObject<boolean>;
  audioRef: MutableRefObject<GameAudio | null>;
  muted: boolean;
  onHud: (hud: HudState) => void;
  onPhaseChange: (phase: GamePhase) => void;
};

const BURJ_HEIGHT_METERS = 828;
const WORLD_HEIGHT = 126;
const TRACK_TURNS = 5.75;
const TRACK_WIDTH = 5.8;
const TWO_PI = Math.PI * 2;
const START_ANGLE = -Math.PI * 0.45;
const MAX_SPEED = 142;
const CAMERA_UP = new THREE.Vector3(0, 1, 0);

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function damp(current: number, target: number, lambda: number, delta: number) {
  return THREE.MathUtils.damp(current, target, lambda, delta);
}

function heightToWorld(height: number) {
  return (height / BURJ_HEIGHT_METERS) * WORLD_HEIGHT;
}

function worldToHeight(y: number) {
  return (y / WORLD_HEIGHT) * BURJ_HEIGHT_METERS;
}

function trackRadiusAt(height: number) {
  const progress = clamp(height / BURJ_HEIGHT_METERS, 0, 1);
  return 29 - progress * 12.5 + Math.sin(progress * Math.PI * 4) * 0.8;
}

function trackRadiusDerivativeAt(height: number) {
  const progress = clamp(height / BURJ_HEIGHT_METERS, 0, 1);
  return -12.5 / BURJ_HEIGHT_METERS + (Math.cos(progress * Math.PI * 4) * Math.PI * 4 * 0.8) / BURJ_HEIGHT_METERS;
}

function trackAngleAt(height: number) {
  return START_ANGLE + (height / BURJ_HEIGHT_METERS) * TRACK_TURNS * TWO_PI;
}

function getTrackSample(height: number, slide = 0): TrackSample {
  const safeHeight = clamp(height, 0, BURJ_HEIGHT_METERS);
  const angle = trackAngleAt(safeHeight);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const baseRadius = trackRadiusAt(safeHeight);
  const radius = baseRadius + slide;
  const outward = new THREE.Vector3(cos, 0, sin);
  const position = new THREE.Vector3(outward.x * radius, heightToWorld(safeHeight) + 0.52, outward.z * radius);
  const dTheta = (TRACK_TURNS * TWO_PI) / BURJ_HEIGHT_METERS;
  const dRadius = trackRadiusDerivativeAt(safeHeight);
  const tangent = new THREE.Vector3(
    dRadius * cos - baseRadius * sin * dTheta,
    WORLD_HEIGHT / BURJ_HEIGHT_METERS,
    dRadius * sin + baseRadius * cos * dTheta
  ).normalize();

  return {
    position,
    tangent,
    outward,
    angle
  };
}

function makeInitialPhysics(bestHeight = 0): PhysicsState {
  return {
    phase: "ready",
    height: 0,
    speed: 0,
    traction: 1,
    throttle: 0,
    slide: 0,
    bestHeight,
    fallReason: null,
    fallPosition: new THREE.Vector3(0, 1, 0),
    fallVelocity: new THREE.Vector3(),
    fallSpin: new THREE.Vector3()
  };
}

function toHud(physics: PhysicsState): HudState {
  const visibleHeight =
    physics.phase === "falling" || physics.phase === "crashed"
      ? clamp(worldToHeight(physics.fallPosition.y), 0, BURJ_HEIGHT_METERS)
      : physics.height;

  return {
    phase: physics.phase,
    height: visibleHeight,
    speed: physics.speed,
    traction: physics.traction,
    throttle: physics.throttle,
    bestHeight: physics.bestHeight,
    progress: clamp((physics.height / BURJ_HEIGHT_METERS) * 100, 0, 100),
    fallReason: physics.fallReason
  };
}

function createTrackGeometry() {
  const segments = 620;
  const vertices: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let index = 0; index <= segments; index += 1) {
    const height = (index / segments) * BURJ_HEIGHT_METERS;
    const sample = getTrackSample(height);
    const inner = sample.position.clone().add(sample.outward.clone().multiplyScalar(-TRACK_WIDTH / 2));
    const outer = sample.position.clone().add(sample.outward.clone().multiplyScalar(TRACK_WIDTH / 2));

    inner.y -= 0.18;
    outer.y -= 0.18;

    vertices.push(inner.x, inner.y, inner.z, outer.x, outer.y, outer.z);
    uvs.push(0, index / 10, 1, index / 10);

    if (index < segments) {
      const base = index * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createRailGeometry(offset: number) {
  const points: THREE.Vector3[] = [];
  const count = 280;

  for (let index = 0; index <= count; index += 1) {
    const height = (index / count) * BURJ_HEIGHT_METERS;
    const sample = getTrackSample(height);
    points.push(sample.position.clone().add(sample.outward.clone().multiplyScalar(offset)).add(new THREE.Vector3(0, 0.58, 0)));
  }

  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, count, 0.12, 8, false);
}

function makeRoadMarks() {
  const marks: Array<{
    position: [number, number, number];
    rotation: [number, number, number];
  }> = [];

  for (let height = 18; height < BURJ_HEIGHT_METERS - 12; height += 28) {
    const sample = getTrackSample(height);
    const marker = new THREE.Object3D();
    marker.position.copy(sample.position);
    marker.position.y += 0.02;
    marker.lookAt(sample.position.clone().add(sample.tangent));

    marks.push({
      position: marker.position.toArray() as [number, number, number],
      rotation: [marker.rotation.x, marker.rotation.y, marker.rotation.z]
    });
  }

  return marks;
}

function createNoiseBuffer(context: AudioContext) {
  const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
  const channel = buffer.getChannelData(0);

  for (let index = 0; index < channel.length; index += 1) {
    channel[index] = Math.random() * 2 - 1;
  }

  return buffer;
}

function createGameAudio(): GameAudio {
  const audioWindow = window as Window & {
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioContextConstructor = window.AudioContext ?? audioWindow.webkitAudioContext;
  const context = new AudioContextConstructor();
  const master = context.createGain();
  const engineGain = context.createGain();
  const slipGain = context.createGain();
  const windGain = context.createGain();
  const engineOscillator = context.createOscillator();
  const engineFilter = context.createBiquadFilter();
  const noiseBuffer = createNoiseBuffer(context);
  const slipSource = context.createBufferSource();
  const slipFilter = context.createBiquadFilter();
  const windSource = context.createBufferSource();
  const windFilter = context.createBiquadFilter();

  master.gain.value = 0.78;
  master.connect(context.destination);

  engineOscillator.type = "sawtooth";
  engineOscillator.frequency.value = 65;
  engineFilter.type = "lowpass";
  engineFilter.frequency.value = 420;
  engineGain.gain.value = 0;
  engineOscillator.connect(engineFilter);
  engineFilter.connect(engineGain);
  engineGain.connect(master);
  engineOscillator.start();

  slipSource.buffer = noiseBuffer;
  slipSource.loop = true;
  slipFilter.type = "bandpass";
  slipFilter.frequency.value = 1800;
  slipFilter.Q.value = 3.8;
  slipGain.gain.value = 0;
  slipSource.connect(slipFilter);
  slipFilter.connect(slipGain);
  slipGain.connect(master);
  slipSource.start();

  windSource.buffer = noiseBuffer;
  windSource.loop = true;
  windFilter.type = "highpass";
  windFilter.frequency.value = 620;
  windGain.gain.value = 0;
  windSource.connect(windFilter);
  windFilter.connect(windGain);
  windGain.connect(master);
  windSource.start();

  function setGain(node: GainNode, value: number, speed = 0.05) {
    node.gain.setTargetAtTime(value, context.currentTime, speed);
  }

  function playTone(frequency: number, duration: number, gainValue: number, type: OscillatorType) {
    if (master.gain.value === 0) {
      return;
    }

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, context.currentTime);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(gainValue, context.currentTime + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + duration);
    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start();
    oscillator.stop(context.currentTime + duration + 0.04);
  }

  return {
    resume() {
      if (context.state !== "running") {
        void context.resume();
      }
    },
    update(input: AudioUpdate) {
      const engineActive = input.phase === "running" || input.phase === "success";
      const slipAmount = input.phase === "running" ? clamp((0.46 - input.traction) * 2.2, 0, 1) : 0;
      const windAmount = input.phase === "falling" ? clamp(input.fallSpeed / 38, 0, 1) : 0;

      engineOscillator.frequency.setTargetAtTime(70 + input.speed * 1.6 + input.throttle * 54, context.currentTime, 0.04);
      engineFilter.frequency.setTargetAtTime(360 + input.throttle * 940, context.currentTime, 0.04);
      slipFilter.frequency.setTargetAtTime(1600 + slipAmount * 1500, context.currentTime, 0.06);
      windFilter.frequency.setTargetAtTime(600 + windAmount * 1200, context.currentTime, 0.08);

      setGain(engineGain, engineActive ? 0.04 + input.throttle * 0.13 : 0);
      setGain(slipGain, slipAmount * 0.16);
      setGain(windGain, windAmount * 0.22, 0.08);
    },
    playCrash() {
      playTone(44, 0.55, 0.38, "square");
      playTone(92, 0.25, 0.18, "sawtooth");
    },
    playSuccess() {
      playTone(330, 0.18, 0.14, "triangle");
      window.setTimeout(() => playTone(495, 0.2, 0.14, "triangle"), 130);
      window.setTimeout(() => playTone(660, 0.26, 0.16, "triangle"), 260);
    },
    playSlipBurst() {
      setGain(slipGain, 0.28, 0.02);
      window.setTimeout(() => setGain(slipGain, 0.08, 0.08), 220);
    },
    setMuted(muted: boolean) {
      master.gain.setTargetAtTime(muted ? 0 : 0.78, context.currentTime, 0.04);
    },
    dispose() {
      engineOscillator.stop();
      slipSource.stop();
      windSource.stop();
      void context.close();
    }
  };
}

function Tower() {
  const tiers = [
    { y: 13, height: 26, bottom: 7.4, top: 6.3, color: "#b8c6c7" },
    { y: 38, height: 24, bottom: 6.2, top: 5.1, color: "#d0d8d3" },
    { y: 61, height: 22, bottom: 5, top: 4.1, color: "#aebfc3" },
    { y: 82, height: 20, bottom: 4, top: 3, color: "#d7ddd6" },
    { y: 100, height: 16, bottom: 2.9, top: 2, color: "#b9c8cc" },
    { y: 113, height: 10, bottom: 1.8, top: 0.9, color: "#eef1e8" }
  ];

  return (
    <group>
      {tiers.map((tier) => (
        <mesh key={`${tier.y}-${tier.height}`} position={[0, tier.y, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[tier.top, tier.bottom, tier.height, 8]} />
          <meshStandardMaterial color={tier.color} roughness={0.34} metalness={0.32} />
        </mesh>
      ))}
      <mesh position={[0, 124.6, 0]} castShadow>
        <coneGeometry args={[0.74, 18, 8]} />
        <meshStandardMaterial color="#fff6d7" emissive="#ffbf4d" emissiveIntensity={0.22} roughness={0.28} metalness={0.45} />
      </mesh>
      {Array.from({ length: 8 }).map((_, index) => {
        const angle = (index / 8) * TWO_PI;
        const x = Math.cos(angle) * 5.8;
        const z = Math.sin(angle) * 5.8;

        return (
          <mesh key={angle} position={[x, 45, z]} rotation={[0, -angle, 0]} castShadow>
            <boxGeometry args={[0.36, 78, 0.18]} />
            <meshStandardMaterial color="#eef1e8" emissive="#4de3d1" emissiveIntensity={0.08} roughness={0.38} metalness={0.26} />
          </mesh>
        );
      })}
    </group>
  );
}

function Track() {
  const trackGeometry = useMemo(() => createTrackGeometry(), []);
  const innerRailGeometry = useMemo(() => createRailGeometry(-TRACK_WIDTH / 2 - 0.18), []);
  const outerRailGeometry = useMemo(() => createRailGeometry(TRACK_WIDTH / 2 + 0.18), []);
  const roadMarks = useMemo(() => makeRoadMarks(), []);

  return (
    <group>
      <mesh geometry={trackGeometry} receiveShadow castShadow>
        <meshStandardMaterial color="#2c3031" roughness={0.18} metalness={0.08} />
      </mesh>
      <mesh geometry={innerRailGeometry} castShadow>
        <meshStandardMaterial color="#f0c15f" emissive="#806020" emissiveIntensity={0.18} roughness={0.36} metalness={0.32} />
      </mesh>
      <mesh geometry={outerRailGeometry} castShadow>
        <meshStandardMaterial color="#4de3d1" emissive="#1e5d58" emissiveIntensity={0.2} roughness={0.3} metalness={0.3} />
      </mesh>
      {roadMarks.map((mark, index) => (
        <mesh key={index} position={mark.position} rotation={mark.rotation} receiveShadow>
          <boxGeometry args={[0.12, 0.035, 2.2]} />
          <meshStandardMaterial color="#f7f4ea" emissive="#fff2c7" emissiveIntensity={0.18} roughness={0.28} />
        </mesh>
      ))}
    </group>
  );
}

function CityBase() {
  const buildings = useMemo(() => {
    return Array.from({ length: 72 }, (_, index) => {
      const ring = 46 + (index % 9) * 8;
      const angle = index * 2.399963229728653;
      const width = 2 + ((index * 7) % 5) * 0.45;
      const depth = 2.4 + ((index * 11) % 6) * 0.38;
      const height = 4 + ((index * 13) % 17) * 0.7;
      return {
        position: [Math.cos(angle) * ring, height / 2 - 0.35, Math.sin(angle) * ring] as [number, number, number],
        scale: [width, height, depth] as [number, number, number],
        color: index % 3 === 0 ? "#373d3b" : index % 3 === 1 ? "#42392e" : "#26393b"
      };
    });
  }, []);

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[118, 96]} />
        <meshStandardMaterial color="#141313" roughness={0.86} />
      </mesh>
      {buildings.map((building, index) => (
        <mesh key={index} position={building.position} castShadow receiveShadow>
          <boxGeometry args={building.scale} />
          <meshStandardMaterial color={building.color} emissive={index % 5 === 0 ? "#ffbf4d" : "#000000"} emissiveIntensity={0.08} roughness={0.68} />
        </mesh>
      ))}
    </group>
  );
}

function Car() {
  return (
    <group>
      <mesh position={[0, 0.48, 0]} castShadow receiveShadow>
        <boxGeometry args={[2.15, 0.72, 3.8]} />
        <meshStandardMaterial color="#d63230" roughness={0.26} metalness={0.18} />
      </mesh>
      <mesh position={[0, 1.05, -0.42]} castShadow>
        <boxGeometry args={[1.45, 0.62, 1.38]} />
        <meshStandardMaterial color="#f1ece2" roughness={0.18} metalness={0.08} />
      </mesh>
      <mesh position={[0, 0.72, -1.96]} castShadow>
        <boxGeometry args={[1.65, 0.28, 0.2]} />
        <meshStandardMaterial color="#ffbf4d" emissive="#ffbf4d" emissiveIntensity={0.5} />
      </mesh>
      {[-1.12, 1.12].map((x) =>
        [-1.24, 1.24].map((z) => (
          <mesh key={`${x}-${z}`} position={[x, 0.24, z]} rotation={[0, 0, Math.PI / 2]} castShadow>
            <cylinderGeometry args={[0.34, 0.34, 0.32, 20]} />
            <meshStandardMaterial color="#101010" roughness={0.72} />
          </mesh>
        ))
      )}
      <pointLight position={[-0.72, 0.7, -2.28]} color="#ffdf89" intensity={4.5} distance={14} />
      <pointLight position={[0.72, 0.7, -2.28]} color="#ffdf89" intensity={4.5} distance={14} />
    </group>
  );
}

function updateRunningPhysics(physics: PhysicsState, spaceDown: boolean, delta: number) {
  const throttleTarget = spaceDown ? 1 : 0;
  physics.throttle = damp(physics.throttle, throttleTarget, throttleTarget > physics.throttle ? 7.5 : 4.8, delta);

  const speedRatio = clamp(physics.speed / MAX_SPEED, 0, 1);
  const stress = physics.throttle * (0.11 + speedRatio * 0.25);
  const recovery = (1 - physics.throttle) * 0.5 + (physics.speed < 22 ? 0.05 : 0);
  physics.traction = clamp(physics.traction + (recovery - stress) * delta, 0, 1);

  const gripPower = 0.38 + physics.traction * 0.62;
  const slopeDrag = 8.5 + (physics.height / BURJ_HEIGHT_METERS) * 3.2;
  const acceleration = physics.throttle * 48 * gripPower - slopeDrag - physics.speed * 0.052;
  physics.speed = clamp(physics.speed + acceleration * delta, 0, MAX_SPEED);

  if (physics.speed < 4 && physics.height > 150 && physics.throttle < 0.08) {
    physics.slide = clamp(physics.slide + delta * 1.8, 0, 6);
  } else {
    const slipSlide = physics.traction < 0.42 ? (0.42 - physics.traction) * 4 : 0;
    physics.slide = damp(physics.slide, slipSlide, 3.6, delta);
  }

  physics.height = clamp(physics.height + physics.speed * delta, 0, BURJ_HEIGHT_METERS);
  physics.bestHeight = Math.max(physics.bestHeight, physics.height);
}

function startFall(physics: PhysicsState, reason: FallReason, audio: GameAudio | null) {
  const sample = getTrackSample(physics.height, physics.slide);
  const outwardKick = 8 + physics.speed * 0.045;
  physics.phase = "falling";
  physics.fallReason = reason;
  physics.fallPosition.copy(sample.position).add(new THREE.Vector3(0, 0.78, 0));
  physics.fallVelocity
    .copy(sample.tangent)
    .multiplyScalar(physics.speed * 0.08)
    .add(sample.outward.clone().multiplyScalar(outwardKick))
    .add(new THREE.Vector3(0, 4.8, 0));
  physics.fallSpin.set(0, 0, 0);
  audio?.playSlipBurst();
}

function updateFallingPhysics(physics: PhysicsState, delta: number) {
  physics.fallVelocity.y -= 36 * delta;
  physics.fallVelocity.multiplyScalar(1 - delta * 0.015);
  physics.fallPosition.addScaledVector(physics.fallVelocity, delta);
  physics.fallSpin.x += delta * 4.8;
  physics.fallSpin.y += delta * 3.2;
  physics.fallSpin.z += delta * 2.4;
  physics.speed = physics.fallVelocity.length() * 6;
}

function placeCarOnTrack(car: THREE.Group, physics: PhysicsState) {
  const sample = getTrackSample(physics.height, physics.slide);
  const target = sample.position.clone().add(sample.tangent);
  car.position.copy(sample.position);
  car.position.y += 0.42;
  car.up.copy(CAMERA_UP);
  car.lookAt(target);
  car.rotateZ(physics.slide * 0.035);
}

function updateCamera(camera: THREE.Camera, physics: PhysicsState, delta: number) {
  let focus: THREE.Vector3;
  let desired: THREE.Vector3;

  if (physics.phase === "falling" || physics.phase === "crashed") {
    focus = physics.fallPosition.clone();
    desired = focus.clone().add(new THREE.Vector3(18, 10, 24));
  } else {
    const sample = getTrackSample(physics.height, physics.slide);
    const climbProgress = physics.height / BURJ_HEIGHT_METERS;
    const perspectiveCamera = camera as THREE.PerspectiveCamera;
    const aspect = perspectiveCamera.isPerspectiveCamera ? perspectiveCamera.aspect : 1.6;
    const narrowBoost = aspect < 0.75 ? (0.75 - aspect) * 38 : 0;

    focus = sample.position.clone().add(sample.outward.clone().multiplyScalar(1.6)).add(new THREE.Vector3(0, 2.6, 0));
    desired = sample.position
      .clone()
      .add(sample.tangent.clone().multiplyScalar(-10 - narrowBoost))
      .add(sample.outward.clone().multiplyScalar(28))
      .add(new THREE.Vector3(0, 7.5 + climbProgress * 6 + narrowBoost * 0.42, 0));
  }

  camera.position.lerp(desired, 1 - Math.exp(-delta * 3.8));
  camera.lookAt(focus);
}

function GameWorld({ physicsRef, spaceDownRef, audioRef, muted, onHud, onPhaseChange }: GameWorldProps) {
  const carRef = useRef<THREE.Group>(null);
  const hudClockRef = useRef(0);

  useFrame((state, rawDelta) => {
    const delta = Math.min(rawDelta, 0.12);
    const physics = physicsRef.current;

    if (physics.phase === "running") {
      updateRunningPhysics(physics, spaceDownRef.current, delta);

      if (physics.height >= BURJ_HEIGHT_METERS) {
        physics.phase = "success";
        physics.height = BURJ_HEIGHT_METERS;
        physics.speed = Math.max(physics.speed * 0.35, 12);
        physics.throttle = 0;
        physics.traction = 1;
        onPhaseChange("success");
        audioRef.current?.playSuccess();
      } else if (physics.height > 64 && physics.traction < 0.13 && physics.speed > 34) {
        startFall(physics, "traction", audioRef.current);
        onPhaseChange("falling");
      } else if (physics.slide > 4.2) {
        startFall(physics, "momentum", audioRef.current);
        onPhaseChange("falling");
      }
    } else if (physics.phase === "success") {
      physics.speed = damp(physics.speed, 0, 1.7, delta);
      physics.throttle = damp(physics.throttle, 0, 4, delta);
      physics.slide = damp(physics.slide, 0, 5, delta);
    } else if (physics.phase === "falling") {
      updateFallingPhysics(physics, delta);

      if (physics.fallPosition.y <= 0.64) {
        physics.fallPosition.y = 0.64;
        physics.speed = 0;
        physics.phase = "crashed";
        onPhaseChange("crashed");
        audioRef.current?.playCrash();
      }
    }

    const car = carRef.current;
    if (car) {
      if (physics.phase === "falling" || physics.phase === "crashed") {
        car.position.copy(physics.fallPosition);
        car.rotation.set(physics.fallSpin.x, physics.fallSpin.y, physics.fallSpin.z);
      } else {
        placeCarOnTrack(car, physics);
      }
    }

    updateCamera(state.camera, physics, delta);

    if (audioRef.current) {
      audioRef.current.setMuted(muted);
      audioRef.current.update({
        phase: physics.phase,
        speed: physics.speed,
        throttle: physics.throttle,
        traction: physics.traction,
        fallSpeed: Math.abs(physics.fallVelocity.y)
      });
    }

    hudClockRef.current += delta;
    if (hudClockRef.current > 0.075) {
      hudClockRef.current = 0;
      onHud(toHud(physics));
    }
  });

  return (
    <>
      <color attach="background" args={["#050607"]} />
      <fog attach="fog" args={["#050607", 64, 190]} />
      <ambientLight intensity={0.34} />
      <directionalLight position={[34, 72, 26]} intensity={2.8} castShadow shadow-mapSize={[2048, 2048]} />
      <pointLight position={[0, 128, 0]} color="#ffbf4d" intensity={7} distance={70} />
      <Stars radius={140} depth={80} count={2400} factor={4} saturation={0.35} fade speed={0.35} />
      <CityBase />
      <Tower />
      <Track />
      <group ref={carRef}>
        <Car />
      </group>
    </>
  );
}

function phaseTitle(phase: GamePhase) {
  switch (phase) {
    case "ready":
      return "Ready";
    case "running":
      return "Climbing";
    case "success":
      return "Top reached";
    case "falling":
      return "Falling";
    case "crashed":
      return "Crashed";
  }
}

function statusCopy(hud: HudState) {
  if (hud.phase === "success") {
    return "The car reached 828m.";
  }

  if (hud.phase === "falling") {
    return hud.fallReason === "momentum" ? "Momentum gave out below the summit." : "Traction broke on the slick track.";
  }

  if (hud.phase === "crashed") {
    return "The run ended below the tower.";
  }

  if (hud.phase === "running") {
    return hud.traction < 0.35 ? "Grip is close to breaking." : "The climb is live.";
  }

  return "Burj Khalifa summit target: 828m.";
}

function formatMeters(value: number) {
  return `${Math.round(value)}m`;
}

function formatSpeed(value: number) {
  return `${Math.round(value)} km/h`;
}

export function BurjClimbGame() {
  const physicsRef = useRef<PhysicsState>(makeInitialPhysics());
  const phaseRef = useRef<GamePhase>("ready");
  const spaceDownRef = useRef(false);
  const audioRef = useRef<GameAudio | null>(null);
  const [hud, setHud] = useState<HudState>(() => toHud(makeInitialPhysics()));
  const [muted, setMuted] = useState(false);

  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = createGameAudio();
      audioRef.current.setMuted(muted);
    }

    audioRef.current.resume();
  }, [muted]);

  const setPhase = useCallback((phase: GamePhase) => {
    physicsRef.current.phase = phase;
    phaseRef.current = phase;
    setHud(toHud(physicsRef.current));
  }, []);

  const startRun = useCallback(() => {
    ensureAudio();
    const bestHeight = physicsRef.current.bestHeight;
    physicsRef.current = makeInitialPhysics(bestHeight);
    physicsRef.current.phase = "running";
    phaseRef.current = "running";
    setHud(toHud(physicsRef.current));
  }, [ensureAudio]);

  const resetRun = useCallback(() => {
    const bestHeight = physicsRef.current.bestHeight;
    physicsRef.current = makeInitialPhysics(bestHeight);
    phaseRef.current = "ready";
    spaceDownRef.current = false;
    setHud(toHud(physicsRef.current));
  }, []);

  const handlePrimaryAction = useCallback(() => {
    if (phaseRef.current === "running" || phaseRef.current === "falling") {
      return;
    }

    startRun();
  }, [startRun]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.code !== "Space") {
        return;
      }

      event.preventDefault();
      spaceDownRef.current = true;
      ensureAudio();

      if (phaseRef.current === "ready" || phaseRef.current === "success" || phaseRef.current === "crashed") {
        startRun();
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (event.code !== "Space") {
        return;
      }

      event.preventDefault();
      spaceDownRef.current = false;
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [ensureAudio, startRun]);

  useEffect(() => {
    audioRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    return () => {
      audioRef.current?.dispose();
    };
  }, []);

  const progressStyle = { "--value": hud.progress } as React.CSSProperties;
  const tractionStyle = { "--value": hud.traction * 100 } as React.CSSProperties;
  const throttleStyle = { "--value": hud.throttle * 100 } as React.CSSProperties;
  const primaryDisabled = hud.phase === "running" || hud.phase === "falling";
  const primaryLabel = hud.phase === "ready" ? "Start Run" : primaryDisabled ? "Live Run" : "Retry";
  const PrimaryIcon = hud.phase === "ready" ? Zap : RotateCcw;

  return (
    <main className="game-shell">
      <div className="game-canvas">
        <Canvas shadows="percentage" camera={{ position: [0, 12, 46], fov: 54, near: 0.1, far: 280 }} dpr={[1, 2]}>
          <GameWorld
            physicsRef={physicsRef}
            spaceDownRef={spaceDownRef}
            audioRef={audioRef}
            muted={muted}
            onHud={setHud}
            onPhaseChange={setPhase}
          />
        </Canvas>
      </div>

      <section className="hud" aria-label="Game status">
        <div className="top-row">
          <div className="status-panel">
            <span className="status-kicker">{phaseTitle(hud.phase)}</span>
            <h1>Burj Khalifa</h1>
            <p>{statusCopy(hud)}</p>
          </div>

          <div className="metric-strip" aria-label="Run metrics">
            <div className="metric">
              <span>Height</span>
              <strong>{formatMeters(hud.height)}</strong>
              <div className="meter">
                <div className="meter-fill" style={progressStyle} />
              </div>
            </div>
            <div className="metric">
              <span>Speed</span>
              <strong>{formatSpeed(hud.speed)}</strong>
              <div className="meter">
                <div className="meter-fill" style={{ "--value": clamp((hud.speed / MAX_SPEED) * 100, 0, 100) } as React.CSSProperties} />
              </div>
            </div>
            <div className="metric">
              <span>Traction</span>
              <strong>{Math.round(hud.traction * 100)}%</strong>
              <div className="meter">
                <div className={`meter-fill ${hud.traction < 0.34 ? "danger" : ""}`} style={tractionStyle} />
              </div>
            </div>
            <div className="metric">
              <span>Best</span>
              <strong>{formatMeters(hud.bestHeight)}</strong>
              <div className="meter">
                <div className="meter-fill" style={throttleStyle} />
              </div>
            </div>
          </div>
        </div>

        <div className="bottom-row">
          <div className="control-strip">
            <button className="primary-button" type="button" onClick={handlePrimaryAction} disabled={primaryDisabled}>
              <PrimaryIcon size={18} aria-hidden="true" />
              {primaryLabel}
            </button>
            <button className="icon-button" type="button" onClick={resetRun} title="Reset" aria-label="Reset run">
              <RotateCcw size={18} aria-hidden="true" />
            </button>
            <button className="icon-button" type="button" onClick={() => setMuted((value) => !value)} title={muted ? "Unmute" : "Mute"} aria-label={muted ? "Unmute" : "Mute"}>
              {muted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
            </button>
          </div>

          <div className="phase-badge">
            <strong>{phaseTitle(hud.phase)}</strong>
            Summit {formatMeters(BURJ_HEIGHT_METERS)}
          </div>
        </div>
      </section>
    </main>
  );
}
