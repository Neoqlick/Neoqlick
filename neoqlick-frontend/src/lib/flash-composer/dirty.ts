/** The composer asks before it is left only once there is a photo: the camera step holds nothing. */
export type Step = 'camera' | 'editor' | 'share';
export const hasWork = (step: Step): boolean => step !== 'camera';
