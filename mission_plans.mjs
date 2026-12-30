// Trusted, ordered mission sources. The address bar selects only a key.
import { defineMissions, planLink } from './mission_plan.mjs?v=030564abdc7af956608392370ac7b187b5ee72264ab8ff5eba9745db81d04097';

export { planLink };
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
]);
