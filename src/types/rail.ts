export interface Station {
  code: string;
  name: string;
  lat: number | null;
  lng: number | null;
  state?: string | null;
  zone?: string | null;
  aliases?: string | null;
  traffic_score?: number;
}

export interface TrainSummary {
  number: string;
  name: string;
  type: string;
  zone: string;
  from_code: string;
  from_name?: string;
  to_code: string;
  to_name?: string;
  departure: string | null;
  arrival: string | null;
  distance: number;
  coaches_json?: string;
}

export interface TrainStop {
  seq: number;
  station_code: string;
  station_name: string;
  arrival: string | null;
  departure: string | null;
  actualArrival?: string | null;
  actualDeparture?: string | null;
  eta?: string | null;
  etd?: string | null;
  platform?: string | null;
  delayArrivalMinutes?: number | null;
  arr_min?: number | null;
  dep_min?: number | null;
  day: number;
  is_halt: number;
  lat: number | null;
  lng: number | null;
  km: number;
}

export interface ChainSegment {
  fromCode: string;
  fromName: string;
  depTime: string | null;
  toCode: string;
  toName: string;
  arrTime: string | null;
  coach: string;
  cls: string;
  berth: number | string;
  type: string;
  vacant: boolean;
  crowdVerified?: boolean;
}

export interface SeatChainPlan {
  id: string;
  switches: number;
  coveragePct: number;
  hasGap: boolean;
  segments: ChainSegment[];
  tteSummary: string;
}

export interface BerthInfo {
  number: number;
  type: string;
  segVacant: (boolean | null)[];
  crowdVerified?: boolean;
  source?: string | null;
}

export interface CoachVacancy {
  coach: string;
  cls: string;
  label: string;
  layout: string;
  totalBerths: number;
  berths: BerthInfo[];
}

export interface ChartVacancyResult {
  train: {
    number: string;
    name: string;
    type: string;
    zone: string;
    from_code: string;
    to_code: string;
    departure: string | null;
    arrival: string | null;
    distance: number;
    runningDays?: string;
    dataSource?: string;
    coachOrder: string[];
  };
  fromStop: TrainStop;
  toStop: TrainStop;
  halts: TrainStop[];
  fromHaltIdx: number;
  toHaltIdx: number;
  vacancyStatus: 'LIVE_AVAILABILITY_API' | 'IMPORTED_CHART' | 'CROWD_VERIFIED' | 'NO_VACANCY_DATA';
  liveAvailability?: unknown;
  directSeats: {
    coach: string;
    cls: string;
    berth: number;
    type: string;
    crowdVerified?: boolean;
  }[];
  directCount: number;
  chains: SeatChainPlan[];
  classSummary: {
    cls: string;
    label: string;
    fullVacant: number;
    partialVacantBerths: number;
    coaches: number;
  }[];
  coaches: CoachVacancy[];
}

export interface LiveTrainSnapshot {
  number: string;
  name: string;
  type: string;
  zone: string;
  fromCode: string;
  toCode: string;
  runningDays?: string;
  dataSource?: string;
  lat: number;
  lng: number;
  bearing: number;
  isLive: boolean;
  speedKmh: number | null;
  delayMin: number | null;
  progressPct: number;
  currentStation: string;
  currentStationName: string;
  nextPassing: string;
  nextHalt: string;
  nextHaltName: string;
  nextHaltArrival: string | null;
  expectedPlatform: number | string | null;
  loco: string | null;
  source: string;
  crowdCount: number;
  coaches: string[];
  plainEnglishAlert: string;
  distanceKm?: number;
  routeCoords?: [number, number][];
  stops?: TrainStop[];
}

export interface StationBoardRow {
  trainNumber: string;
  trainName: string;
  type: string;
  origin: string;
  destination: string;
  scheduledArr: string | null;
  scheduledDep: string | null;
  expectedTime: string;
  delayMin: number | null;
  platform: number | string | null;
  status: string;
  isLive: boolean;
  etaMin?: number;
  coaches: string[];
}

export interface CellTowerReading {
  mcc: number;
  mnc: number;
  lac: number;
  cid: number;
  pci?: number;
  radio: string;
  dbm: number;
  registered: boolean;
}

export interface NativeTelemetrySnapshot {
  platform: 'android' | 'web';
  gpsAvailable: boolean;
  lat: number | null;
  lng: number | null;
  speedKmh: number | null;
  accuracyM: number | null;
  altitudeM: number | null;
  cellSupported: boolean;
  towers: CellTowerReading[];
  timestamp: number;
  permissionState: string;
}

export interface RailfanMessage {
  id: number;
  room: string;
  author: string;
  badge: string;
  train_number: string | null;
  loco_number: string | null;
  station_code: string | null;
  message: string;
  created_at: number;
}

export type AppTab = 'chart' | 'radar' | '3d' | 'inside' | 'journal' | 'settings';
export type LangCode = 'en' | 'hi';
