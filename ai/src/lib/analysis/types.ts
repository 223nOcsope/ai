export interface Word {
  w: string;
  s: number;
  e: number;
}

export interface TranscriptSeg {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}

export type Range = [number, number];

export interface Cue {
  start: number; // source-video time
  end: number;
  text: string;
}
