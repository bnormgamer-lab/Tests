// Trusted, ordered mission sources. The address bar selects only a key.
import { defineMissions, planLink } from './mission_plan.mjs?v=2abffeb187d5232af6b1a5bcf6f7aaeb42a66d62604a87f352f4525d58fb17ab';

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
