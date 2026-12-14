export type Input = { text: string; at: number; source?: string };
export type Candidate = { id: number; title: string; deadlines: string[] };
export type Card = {
  unlinked?: boolean;
  repeated?: boolean;
  reopen?: boolean;
  title: string;
  notes: string;
  sources: string[];
  dates: number[];
  target?: number;
  category?: string;
  missing?: 'date' | 'time' | 'datetime';
  partialDate?: string;
  partialTime?: string;
  reminderAt?: number;
  leadMinutes?: number;
};
