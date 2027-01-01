// Trusted, ordered mission sources. The address bar selects only a key.
import { defineMissions } from './mission_plan.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';

export const { choices, missions } = defineMissions([
    {
        key: 'crossing', title: 'Toad Crossing', display: 'pitched',
        mod: 'valley', mission: 'valley:mission:crossing', paths: ['assets/missions/crossing.ron'],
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
    {
        key: 'garden', title: 'The Black Powder Garden', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:garden', paths: ['assets/missions/cabinet/garden.ron'],
    },
    {
        key: 'thunder', title: 'Thunder by the Inch', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:thunder', paths: ['assets/missions/cabinet/thunder.ron'],
    },
    {
        key: 'funeral', title: 'The Fireworks Funeral', display: 'pitched',
        mod: 'cabinet', mission: 'cabinet:mission:funeral', paths: ['assets/missions/cabinet/funeral.ron'],
    },
]);
