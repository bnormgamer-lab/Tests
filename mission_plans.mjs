// Trusted, ordered mission sources. The address bar selects only a key.
import { defineMissions } from './mission_plan.mjs?v=d09cd983bc52200ecd23adef9c77be6a11d716d74438ced84bf4b4f017c11838';

export const { choices, missions } = defineMissions([
    {
        key: 'crossing', title: 'Crossing', display: 'top-down',
        mod: 'demo', mission: 'demo:mission:crossing',
        paths: ['assets/missions/demo_mission.ron', 'assets/missions/crossing_plan.ron'],
    },
    {
        key: 'post', title: 'The Last Post', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:post', paths: ['assets/missions/cabinet/post.ron'],
    },
    {
        key: 'stag', title: 'The Porcelain Stag', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:stag', paths: ['assets/missions/cabinet/stag.ron'],
    },
    {
        key: 'bell', title: 'The Second Bell', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:bell', paths: ['assets/missions/cabinet/bell.ron'],
    },
    {
        key: 'change', title: 'Small Change', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:change', paths: ['assets/missions/cabinet/change.ron'],
    },
    {
        key: 'mill', title: 'The Silk Mill', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:mill', paths: ['assets/missions/cabinet/mill.ron'],
    },
    {
        key: 'mask', title: 'The Mask Ball', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:mask', paths: ['assets/missions/cabinet/mask.ron'],
    },
    {
        key: 'chair', title: 'The Empty Chair', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:chair', paths: ['assets/missions/cabinet/chair.ron'],
    },
]);
