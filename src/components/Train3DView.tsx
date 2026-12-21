import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Box, Camera, Gauge, Radio, RefreshCw, Sparkles } from 'lucide-react';
import { apiFetch } from '../services/api';
import { getT } from '../i18n/translations';
import type { LangCode, LiveTrainSnapshot } from '../types/rail';

interface Train3DViewProps {
  lang: LangCode;
  initialTrain?: string;
}

type CamMode = 'aerial' | 'cab' | 'coach' | 'inside';
type RakeStyle = 'vande_bharat' | 'wap7_lhb';

export function Train3DView({ lang, initialTrain = '22436' }: Train3DViewProps) {
  const t = getT(lang).view3d;
  const mountRef = useRef<HTMLDivElement>(null);

  const [trainNo, setTrainNo] = useState(initialTrain);
  const [liveInfo, setLiveInfo] = useState<LiveTrainSnapshot | null>(null);
  const [rakeStyle, setRakeStyle] = useState<RakeStyle>('vande_bharat');
  const [camMode, setCamMode] = useState<CamMode>('aerial');
  const [speedKmh, setSpeedKmh] = useState(118);
  const [autoSync, setAutoSync] = useState(true);
  const [loading, setLoading] = useState(false);

  // Refs read by animation loop without recreating WebGL scene
  const camModeRef = useRef<CamMode>(camMode);
  const speedRef = useRef<number>(speedKmh);
  const orbitRef = useRef({ yaw: 0.72, pitch: 0.34, dist: 24, dragging: false, lastX: 0, lastY: 0 });

  useEffect(() => {
    camModeRef.current = camMode;
  }, [camMode]);

  useEffect(() => {
    speedRef.current = speedKmh;
  }, [speedKmh]);

  useEffect(() => {
    if (initialTrain) setTrainNo(initialTrain);
  }, [initialTrain]);

  const fetchTrain = async (num = trainNo) => {
    setLoading(true);
    try {
      const res = await apiFetch<{ live: LiveTrainSnapshot }>(`/api/trains/${encodeURIComponent(num)}`);
      if (res.live) {
        setLiveInfo(res.live);
        setRakeStyle(res.live.type === 'VB' ? 'vande_bharat' : 'wap7_lhb');
        if (autoSync) {
          setSpeedKmh(Math.max(30, res.live.speedKmh || 95));
        }
      }
    } catch {
      // keep existing liveInfo
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTrain(trainNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trainNo]);

  // Build & run Three.js 3D Railway Scene
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 480;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#060b16');
    scene.fog = new THREE.FogExp2('#060b16', 0.0085);

    const camera = new THREE.PerspectiveCamera(52, width / height, 0.2, 350);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Lighting
    const hemi = new THREE.HemisphereLight('#7dd3fc', '#0f172a', 0.85);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight('#fff7ed', 1.45);
    sun.position.set(28, 42, 22);
    sun.castShadow = true;
    scene.add(sun);

    const rim = new THREE.DirectionalLight('#38bdf8', 0.5);
    rim.position.set(-25, 14, -20);
    scene.add(rim);

    // Ground plane + Ballast bed + River strip
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(500, 500),
      new THREE.MeshStandardMaterial({ color: '#0a1220', roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.32;
    scene.add(ground);

    const ballast = new THREE.Mesh(
      new THREE.BoxGeometry(3.8, 0.22, 420),
      new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.9 })
    );
    ballast.position.y = -0.2;
    scene.add(ballast);

    // Dual Steel Rails
    const railMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.85, roughness: 0.25 });
    const leftRail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 420), railMat);
    leftRail.position.set(-0.84, 0.02, 0);
    const rightRail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 420), railMat);
    rightRail.position.set(0.84, 0.02, 0);
    scene.add(leftRail, rightRail);

    // Overhead Catenary Wire
    const oheWire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 0.02, 420, 6),
      new THREE.MeshStandardMaterial({ color: '#64748b', metalness: 0.8 })
    );
    oheWire.rotation.x = Math.PI / 2;
    oheWire.position.set(0, 5.2, 0);
    scene.add(oheWire);

    // Moving Scenery Group (Sleepers, OHE Masts, Bridge, Station Platform)
    const sceneryGroup = new THREE.Group();
    scene.add(sceneryGroup);

    const sleeperGeo = new THREE.BoxGeometry(2.5, 0.1, 0.24);
    const sleeperMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.85 });
    const sleepers: THREE.Mesh[] = [];
    for (let z = -140; z <= 140; z += 1.6) {
      const s = new THREE.Mesh(sleeperGeo, sleeperMat);
      s.position.set(0, -0.06, z);
      sceneryGroup.add(s);
      sleepers.push(s);
    }

    // OHE Masts & Glowing Signals
    const mastMat = new THREE.MeshStandardMaterial({ color: '#475569', metalness: 0.7, roughness: 0.4 });
    const masts: THREE.Group[] = [];
    for (let z = -135; z <= 135; z += 27) {
      const g = new THREE.Group();
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 5.8, 0.18), mastMat);
      post.position.set(2.35, 2.7, 0);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.1, 0.1), mastMat);
      arm.position.set(1.2, 5.25, 0);
      g.add(post, arm);

      if (Math.abs(z % 54) === 0) {
        const sigPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4.2, 8), mastMat);
        sigPole.position.set(-2.3, 2.0, 0);
        const sigHead = new THREE.Mesh(
          new THREE.BoxGeometry(0.32, 0.85, 0.22),
          new THREE.MeshStandardMaterial({ color: '#0f172a' })
        );
        sigHead.position.set(-2.3, 4.0, 0);
        const greenAspect = new THREE.Mesh(
          new THREE.SphereGeometry(0.1, 10, 10),
          new THREE.MeshBasicMaterial({ color: '#10b981' })
        );
        greenAspect.position.set(-2.3, 4.18, 0.12);
        g.add(sigPole, sigHead, greenAspect);
      }
      g.position.z = z;
      sceneryGroup.add(g);
      masts.push(g);
    }

    // Iconic Steel River Truss Bridge & Water Strip (scrolling environment)
    const envLandmarks = new THREE.Group();
    const river = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 32),
      new THREE.MeshStandardMaterial({ color: '#0c4a6e', metalness: 0.45, roughness: 0.2 })
    );
    river.rotation.x = -Math.PI / 2;
    river.position.set(0, -0.27, -70);
    envLandmarks.add(river);

    const trussMat = new THREE.MeshStandardMaterial({ color: '#64748b', metalness: 0.65, roughness: 0.4 });
    for (let bz = -84; bz <= -56; bz += 7) {
      for (const side of [-2.0, 2.0]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.22, 4.2, 0.22), trussMat);
        pillar.position.set(side, 2.0, bz);
        envLandmarks.add(pillar);
      }
      const topBeam = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.22, 0.22), trussMat);
      topBeam.position.set(0, 4.1, bz);
      envLandmarks.add(topBeam);
    }
    const bridgeGirderL = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.35, 32), trussMat);
    bridgeGirderL.position.set(-2.0, 4.1, -70);
    const bridgeGirderR = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.35, 32), trussMat);
    bridgeGirderR.position.set(2.0, 4.1, -70);
    envLandmarks.add(bridgeGirderL, bridgeGirderR);

    // Station Platform Landmark
    const platform = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 0.9, 36),
      new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.85 })
    );
    platform.position.set(3.9, 0.25, 48);
    const pfRoof = new THREE.Mesh(
      new THREE.BoxGeometry(4.0, 0.14, 34),
      new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.4 })
    );
    pfRoof.position.set(3.9, 3.7, 48);
    const yellowBoard = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, 0.75, 4.2),
      new THREE.MeshStandardMaterial({ color: '#facc15', emissive: '#ca8a04', emissiveIntensity: 0.35 })
    );
    yellowBoard.position.set(2.3, 2.3, 48);
    envLandmarks.add(platform, pfRoof, yellowBoard);
    scene.add(envLandmarks);

    // Build Train Assembly
    const trainGroup = new THREE.Group();
    scene.add(trainGroup);
    const wheels: THREE.Mesh[] = [];

    function addBogies(parent: THREE.Group, zFront: number, zBack: number) {
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.14, 16);
      const wheelMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.8, roughness: 0.3 });
      for (const bz of [zFront, zBack]) {
        for (const dz of [-0.7, 0.7]) {
          for (const x of [-0.84, 0.84]) {
            const w = new THREE.Mesh(wheelGeo, wheelMat);
            w.rotation.z = Math.PI / 2;
            w.position.set(x, 0.36, bz + dz);
            parent.add(w);
            wheels.push(w);
          }
        }
      }
    }

    const coachMeshes: THREE.Group[] = [];
    const coachLen = 11.2;
    const gap = 0.45;

    if (rakeStyle === 'vande_bharat') {
      // Aerodynamic Vande Bharat Driving Trailer Coach (Front at -Z)
      const lead = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2.55, 2.45, coachLen - 2.2),
        new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.25, metalness: 0.2 })
      );
      body.position.set(0, 1.8, 1.1);
      lead.add(body);

      // Sloped aerodynamic nose
      const nose = new THREE.Mesh(
        new THREE.ConeGeometry(1.55, 3.2, 4),
        new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.2, metalness: 0.25 })
      );
      nose.rotation.x = -Math.PI / 2;
      nose.rotation.z = Math.PI / 4;
      nose.scale.set(1.14, 1, 0.95);
      nose.position.set(0, 1.55, -coachLen / 2 + 0.7);
      lead.add(nose);

      // Saffron/Blue Vande Bharat livery stripe
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.24, coachLen - 1.5),
        new THREE.MeshStandardMaterial({ color: '#f97316', emissive: '#ea580c', emissiveIntensity: 0.25 })
      );
      stripe.position.set(0, 1.15, 0.75);
      lead.add(stripe);

      // Continuous tinted window band
      const winBand = new THREE.Mesh(
        new THREE.BoxGeometry(2.61, 0.78, coachLen - 2.6),
        new THREE.MeshStandardMaterial({ color: '#0f172a', emissive: '#0284c7', emissiveIntensity: 0.42, roughness: 0.1 })
      );
      winBand.position.set(0, 2.1, 1.15);
      lead.add(winBand);

      // Twin LED Headlights
      const hlMat = new THREE.MeshBasicMaterial({ color: '#fef08a' });
      for (const hx of [-0.62, 0.62]) {
        const hl = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), hlMat);
        hl.position.set(hx, 1.25, -coachLen / 2 - 0.6);
        lead.add(hl);
      }

      addBogies(lead, -3.5, 3.5);
      lead.position.z = 0;
      trainGroup.add(lead);
      coachMeshes.push(lead);

      // Trailing Vande Bharat AC Coaches (Coach 1 has full 3D walk-through interior for "Inside Coach" view!)
      for (let i = 1; i <= 4; i++) {
        const c = new THREE.Group();
        const isInteriorCoach = i === 1;

        if (isInteriorCoach) {
          // Floor & center aisle carpet
          const floor = new THREE.Mesh(
            new THREE.BoxGeometry(2.5, 0.14, coachLen),
            new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.7 })
          );
          floor.position.set(0, 0.65, 0);
          const aisle = new THREE.Mesh(
            new THREE.BoxGeometry(0.68, 0.15, coachLen - 0.2),
            new THREE.MeshStandardMaterial({ color: '#0ea5e9', emissive: '#0369a1', emissiveIntensity: 0.28 })
          );
          aisle.position.set(0, 0.66, 0);

          // Lower side skirts & transparent tinted side glass
          for (const side of [-1, 1]) {
            const skirt = new THREE.Mesh(
              new THREE.BoxGeometry(0.1, 0.78, coachLen),
              new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.3 })
            );
            skirt.position.set(side * 1.22, 1.06, 0);
            const stripe = new THREE.Mesh(
              new THREE.BoxGeometry(0.12, 0.18, coachLen),
              new THREE.MeshStandardMaterial({ color: '#f97316' })
            );
            stripe.position.set(side * 1.23, 1.05, 0);
            const glass = new THREE.Mesh(
              new THREE.BoxGeometry(0.06, 1.05, coachLen - 0.2),
              new THREE.MeshPhysicalMaterial({
                color: '#38bdf8',
                transparent: true,
                opacity: 0.22,
                roughness: 0.1,
              })
            );
            glass.position.set(side * 1.22, 1.98, 0);
            c.add(skirt, stripe, glass);
          }

          // Roof + warm LED ceiling strip
          const roof = new THREE.Mesh(
            new THREE.BoxGeometry(2.54, 0.18, coachLen),
            new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.3 })
          );
          roof.position.set(0, 2.95, 0);
          const ledStrip = new THREE.Mesh(
            new THREE.BoxGeometry(0.32, 0.05, coachLen - 0.6),
            new THREE.MeshBasicMaterial({ color: '#e0f2fe' })
          );
          ledStrip.position.set(0, 2.84, 0);
          c.add(floor, aisle, roof, ledStrip);

          // 3D Ergonomic Executive/Chair-Car Seats (2+2 rows inside cabin)
          const seatMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.5 });
          const headMat = new THREE.MeshStandardMaterial({ color: '#10b981', roughness: 0.4 });
          for (let rz = -4.2; rz <= 4.2; rz += 1.2) {
            for (const sx of [-0.95, -0.58, 0.58, 0.95]) {
              const base = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.38), seatMat);
              base.position.set(sx, 1.05, rz);
              const back = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.68, 0.1), seatMat);
              back.position.set(sx, 1.42, rz + 0.16);
              const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.11), headMat);
              head.position.set(sx, 1.82, rz + 0.16);
              c.add(base, back, head);
            }
          }
        } else {
          const cBody = new THREE.Mesh(
            new THREE.BoxGeometry(2.55, 2.45, coachLen),
            new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.25, metalness: 0.15 })
          );
          cBody.position.set(0, 1.8, 0);
          c.add(cBody);

          const cStripe = new THREE.Mesh(
            new THREE.BoxGeometry(2.59, 0.22, coachLen + 0.02),
            new THREE.MeshStandardMaterial({ color: i === 2 ? '#10b981' : '#0284c7' })
          );
          cStripe.position.set(0, 1.12, 0);
          c.add(cStripe);

          const cWin = new THREE.Mesh(
            new THREE.BoxGeometry(2.59, 0.8, coachLen - 0.6),
            new THREE.MeshStandardMaterial({ color: '#0f172a', emissive: '#38bdf8', emissiveIntensity: 0.35 })
          );
          cWin.position.set(0, 2.1, 0);
          c.add(cWin);
        }

        // Roof AC & Pantograph on coach 2
        if (i === 2) {
          const panto = new THREE.Mesh(
            new THREE.BoxGeometry(0.9, 0.7, 1.1),
            new THREE.MeshStandardMaterial({ color: '#f59e0b', metalness: 0.7 })
          );
          panto.position.set(0, 3.35, 0);
          c.add(panto);
        }

        addBogies(c, -3.8, 3.8);
        c.position.z = i * (coachLen + gap);
        trainGroup.add(c);
        coachMeshes.push(c);
      }
    } else {
      // Iconic Indian Railways WAP-7 Electric Locomotive + LHB Crimson/Rajdhani Coaches
      const loco = new THREE.Group();
      const lBody = new THREE.Mesh(
        new THREE.BoxGeometry(2.55, 2.65, 10.6),
        new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.3, metalness: 0.25 })
      );
      lBody.position.set(0, 1.95, 0);
      loco.add(lBody);

      const redBand = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.62, 10.65),
        new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.35 })
      );
      redBand.position.set(0, 1.45, 0);
      loco.add(redBand);

      const cabGlass = new THREE.Mesh(
        new THREE.BoxGeometry(2.1, 0.72, 0.14),
        new THREE.MeshStandardMaterial({ color: '#020617', emissive: '#0ea5e9', emissiveIntensity: 0.4 })
      );
      cabGlass.position.set(0, 2.45, -5.32);
      loco.add(cabGlass);

      // Dual Pantographs
      for (const pz of [-2.8, 2.8]) {
        const panto = new THREE.Mesh(
          new THREE.BoxGeometry(1.0, 0.8, 1.2),
          new THREE.MeshStandardMaterial({ color: '#ef4444', metalness: 0.6 })
        );
        panto.position.set(0, 3.65, pz);
        loco.add(panto);
      }

      // Twin Headlight + SpotBeam
      const hl = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), new THREE.MeshBasicMaterial({ color: '#fef08a' }));
      hl.position.set(0, 2.95, -5.35);
      loco.add(hl);

      addBogies(loco, -3.4, 3.4);
      trainGroup.add(loco);
      coachMeshes.push(loco);

      // LHB Coaches (Coach 1 has transparent cutaway cabin with 3-tier & side berths for "Inside Coach" view!)
      for (let i = 1; i <= 4; i++) {
        const c = new THREE.Group();
        const isVacantCoach = i === 1 || i === 2;
        const isInteriorCoach = i === 1;

        if (isInteriorCoach) {
          const floor = new THREE.Mesh(
            new THREE.BoxGeometry(2.48, 0.14, coachLen),
            new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.8 })
          );
          floor.position.set(0, 0.65, 0);
          const corridor = new THREE.Mesh(
            new THREE.BoxGeometry(0.55, 0.15, coachLen - 0.2),
            new THREE.MeshStandardMaterial({ color: '#334155' })
          );
          corridor.position.set(0.52, 0.66, 0);
          const roof = new THREE.Mesh(
            new THREE.BoxGeometry(2.48, 0.2, coachLen),
            new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.4 })
          );
          roof.position.set(0, 3.05, 0);
          const led = new THREE.Mesh(
            new THREE.BoxGeometry(0.28, 0.05, coachLen - 0.5),
            new THREE.MeshBasicMaterial({ color: '#fef3c7' })
          );
          led.position.set(0.4, 2.93, 0);
          c.add(floor, corridor, roof, led);

          for (const side of [-1, 1]) {
            const lowerWall = new THREE.Mesh(
              new THREE.BoxGeometry(0.08, 0.78, coachLen),
              new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.35 })
            );
            lowerWall.position.set(side * 1.22, 1.06, 0);
            const glass = new THREE.Mesh(
              new THREE.BoxGeometry(0.06, 1.15, coachLen - 0.2),
              new THREE.MeshPhysicalMaterial({ color: '#34d399', transparent: true, opacity: 0.18 })
            );
            glass.position.set(side * 1.22, 2.02, 0);
            c.add(lowerWall, glass);
          }

          // 3D Sleeper/3AC Berths: main bays (left) + side berths (right), emerald = vacant chart berth!
          const bookedMat = new THREE.MeshStandardMaterial({ color: '#1d4ed8', roughness: 0.55 });
          const vacantMat = new THREE.MeshStandardMaterial({
            color: '#10b981',
            emissive: '#059669',
            emissiveIntensity: 0.35,
            roughness: 0.4,
          });
          for (let bz = -4.0; bz <= 4.0; bz += 2.0) {
            for (const tierY of [1.05, 1.72, 2.38]) {
              const isVac = bz === 0 && tierY === 1.05;
              const mainBerth = new THREE.Mesh(
                new THREE.BoxGeometry(1.35, 0.1, 0.62),
                isVac ? vacantMat : bookedMat
              );
              mainBerth.position.set(-0.48, tierY, bz);
              c.add(mainBerth);
            }
            for (const sideY of [1.05, 2.15]) {
              const sideBerth = new THREE.Mesh(
                new THREE.BoxGeometry(0.48, 0.1, 1.55),
                bz === 2.0 && sideY === 1.05 ? vacantMat : bookedMat
              );
              sideBerth.position.set(0.95, sideY, bz);
              c.add(sideBerth);
            }
          }
        } else {
          const cBody = new THREE.Mesh(
            new THREE.BoxGeometry(2.52, 2.45, coachLen),
            new THREE.MeshStandardMaterial({
              color: '#b91c1c',
              emissive: isVacantCoach ? '#10b981' : '#000000',
              emissiveIntensity: isVacantCoach ? 0.16 : 0,
              roughness: 0.32,
            })
          );
          cBody.position.set(0, 1.82, 0);
          c.add(cBody);

          const greyRoof = new THREE.Mesh(
            new THREE.BoxGeometry(2.42, 0.25, coachLen),
            new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.4 })
          );
          greyRoof.position.set(0, 3.12, 0);
          c.add(greyRoof);

          const windows = new THREE.Mesh(
            new THREE.BoxGeometry(2.56, 0.72, coachLen - 0.9),
            new THREE.MeshStandardMaterial({
              color: '#0f172a',
              emissive: isVacantCoach ? '#34d399' : '#f59e0b',
              emissiveIntensity: 0.3,
            })
          );
          windows.position.set(0, 2.05, 0);
          c.add(windows);
        }

        addBogies(c, -3.8, 3.8);
        c.position.z = i * (coachLen + gap);
        trainGroup.add(c);
        coachMeshes.push(c);
      }
    }

    // Pointer Drag Orbit controls
    const dom = renderer.domElement;
    const onDown = (e: PointerEvent) => {
      orbitRef.current.dragging = true;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!orbitRef.current.dragging) return;
      const dx = e.clientX - orbitRef.current.lastX;
      const dy = e.clientY - orbitRef.current.lastY;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
      orbitRef.current.yaw -= dx * 0.007;
      orbitRef.current.pitch = Math.max(0.08, Math.min(1.25, orbitRef.current.pitch + dy * 0.005));
    };
    const onUp = () => {
      orbitRef.current.dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitRef.current.dist = Math.max(8, Math.min(55, orbitRef.current.dist + e.deltaY * 0.02));
    };
    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 480;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const metersPerSec = (speedRef.current * 1000) / 3600;
      const step = metersPerSec * dt * 0.6;

      // Move sleepers & masts toward +Z to give crisp forward motion
      for (const s of sleepers) {
        s.position.z += step;
        if (s.position.z > 140) s.position.z -= 280;
      }
      for (const m of masts) {
        m.position.z += step;
        if (m.position.z > 135) m.position.z -= 270;
      }
      envLandmarks.position.z += step;
      if (envLandmarks.position.z > 130) envLandmarks.position.z = -120;

      // Spin wheels
      const wheelRot = step / 0.36;
      for (const w of wheels) {
        w.rotation.x -= wheelRot;
      }

      // Subtle coach suspension vibration
      trainGroup.position.y = Math.sin(now * 0.012) * 0.015;

      // Camera Mode Positioning (Coach 1 is centered at z = coachLen + gap = 11.65)
      const mode = camModeRef.current;
      if (mode === 'cab') {
        camera.position.set(0, 2.75, -5.6);
        camera.lookAt(0, 1.8, -50);
      } else if (mode === 'coach') {
        camera.position.set(10.5, 3.8, 16);
        camera.lookAt(0, 2.0, 15);
      } else if (mode === 'inside') {
        camera.position.set(0.25, 1.95, 16.4);
        camera.lookAt(0.0, 1.55, 6.2);
      } else {
        // Aerial interactive orbit
        const { yaw, pitch, dist } = orbitRef.current;
        const targetZ = 10;
        camera.position.set(
          Math.sin(yaw) * Math.cos(pitch) * dist,
          Math.sin(pitch) * dist + 1.5,
          targetZ + Math.cos(yaw) * Math.cos(pitch) * dist
        );
        camera.lookAt(0, 1.8, targetZ);
      }

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
    };
  }, [rakeStyle]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-cyan-300 mb-1">
            <Sparkles className="w-3.5 h-3.5" /> RailRadar 3D Upgraded · WebGL Live Corridor
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
            <Box className="w-5 h-5 text-cyan-400" /> {t.title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={trainNo}
            onChange={(e) => setTrainNo(e.target.value)}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-white outline-none"
          >
            <option value="22436">22436 · Vande Bharat (NDLS–BSB)</option>
            <option value="20171">20171 · Vande Bharat (RKMP–NZM)</option>
            <option value="12951">12951 · Mumbai Rajdhani (MMCT–NDLS)</option>
            <option value="12301">12301 · Howrah Rajdhani (HWH–NDLS)</option>
            <option value="12002">12002 · Bhopal Shatabdi (NDLS–BPL)</option>
            <option value="12622">12622 · Tamil Nadu Exp (NDLS–MAS)</option>
          </select>

          <button
            type="button"
            onClick={() => fetchTrain(trainNo)}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-cyan-300 inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Sync
          </button>
        </div>
      </div>

      {/* 3D Canvas Viewport */}
      <div className="relative rounded-2xl overflow-hidden border border-slate-800 bg-[#060b16] shadow-2xl">
        <div ref={mountRef} className="w-full h-[380px] sm:h-[500px] cursor-grab active:cursor-grabbing" />

        {/* Live HUD Overlay */}
        {liveInfo && (
          <div className="absolute top-3 left-3 right-3 pointer-events-none flex flex-wrap items-start justify-between gap-2">
            <div className="pointer-events-auto rounded-xl bg-slate-950/85 border border-slate-800 px-3.5 py-2.5 backdrop-blur-md">
              <div className="flex items-center gap-2">
                <Radio className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
                <span className="font-mono text-xs font-bold text-cyan-300">{liveInfo.number}</span>
                <span className="text-xs font-bold text-white">{liveInfo.name}</span>
              </div>
              <div className="text-[11px] font-mono text-slate-300 mt-1">
                Section: <strong className="text-emerald-300">{liveInfo.currentStation}</strong> · Next Halt:{' '}
                <strong className="text-amber-300">{liveInfo.nextHalt}</strong>
                {liveInfo.expectedPlatform ? ` (PF-${liveInfo.expectedPlatform})` : ''}
                {liveInfo.loco ? ` · Loco: ${liveInfo.loco}` : ''} · {liveInfo.source}
              </div>
            </div>

            <div className="pointer-events-auto rounded-xl bg-slate-950/85 border border-slate-800 px-3.5 py-2 backdrop-blur-md text-right">
              <div className="text-[10px] uppercase text-slate-400 font-mono">3D Speed</div>
              <div className="text-lg font-mono font-extrabold text-cyan-300">{speedKmh} km/h</div>
            </div>
          </div>
        )}

        {/* Bottom Camera & Rake Controls */}
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
          <div className="pointer-events-auto flex flex-wrap gap-1.5 bg-slate-950/85 border border-slate-800 p-1.5 rounded-xl backdrop-blur-md">
            {(
              [
                ['aerial', t.camAerial],
                ['cab', t.camCab],
                ['coach', t.camCoach],
                ['inside', t.camInside],
              ] as [CamMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setCamMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition ${
                  camMode === mode ? 'bg-cyan-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Camera className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-2 bg-slate-950/85 border border-slate-800 px-3 py-1.5 rounded-xl backdrop-blur-md">
            <button
              type="button"
              onClick={() => setRakeStyle('vande_bharat')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                rakeStyle === 'vande_bharat' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
              }`}
            >
              Vande Bharat 3D
            </button>
            <button
              type="button"
              onClick={() => setRakeStyle('wap7_lhb')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                rakeStyle === 'wap7_lhb' ? 'bg-rose-500 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              WAP-7 + LHB
            </button>

            <div className="flex items-center gap-2 pl-2 border-l border-slate-800">
              <Gauge className="w-3.5 h-3.5 text-cyan-400" />
              <input
                type="range"
                min={0}
                max={160}
                value={speedKmh}
                onChange={(e) => {
                  setAutoSync(false);
                  setSpeedKmh(Number(e.target.value));
                }}
                className="w-24 accent-cyan-400"
              />
            </div>
          </div>
        </div>
      </div>

      <p className="text-xs text-slate-400 text-center">
        Tip: Drag anywhere in <strong>Aerial Radar</strong> mode to rotate 360°, scroll to zoom, or switch to{' '}
        <strong>Loco Cab</strong> and <strong>Inside Coach</strong> views. Emerald-lit LHB coaches highlight coaches with vacant chart berths.
      </p>
    </div>
  );
}
