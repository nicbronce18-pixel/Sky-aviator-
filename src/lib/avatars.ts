import avatar1 from '../assets/images/avatar_pilot_1_1797634244278.jpg';
import avatar2 from '../assets/images/avatar_pilot_2_1797634241677.jpg';
import avatar3 from '../assets/images/avatar_pilot_3_1797634242930.jpg';
import avatar4 from '../assets/images/avatar_pilot_4_1797634243690.jpg';
import avatar5 from '../assets/images/avatar_pilot_5_1797634243923.jpg';
import avatar6 from '../assets/images/avatar_pilot_6_1797634243696.jpg';

export const PILOT_AVATARS: readonly string[] = [
  avatar1,
  avatar2,
  avatar3,
  avatar4,
  avatar5,
  avatar6,
];

export const STACK_AVATARS: readonly string[] = [avatar1, avatar2, avatar3];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function getPilotAvatarUrl(avatarId = 0, seed?: string): string {
  const index = seed ? hashSeed(`${seed}_${avatarId}`) : Math.abs(avatarId);
  return PILOT_AVATARS[index % PILOT_AVATARS.length];
}
