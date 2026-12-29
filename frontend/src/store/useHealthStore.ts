import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Whether a meal marked cooked goes to Apple Health or Health Connect (the
 * switch in Settings, under Nutrition). Kept on the phone, not with the
 * account: that is where Health is. On until somebody switches it off; the
 * phone's own permission is asked for besides.
 */
export const useHealthStore = create<{ on: boolean; setOn: (on: boolean) => void }>()(
  persist((set) => ({ on: true, setOn: (on) => set({ on }) }), { name: 'mealbot_health' }),
);
