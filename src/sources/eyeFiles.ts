export type EyeFile = keyof typeof __EYE_FILES__;

/** The address of one of the eye model's files, always inside Orbit's own site path. */
export const eyeFileUrl = (file: EyeFile) =>
  new URL(import.meta.env.BASE_URL + __EYE_FILES__[file].path, self.location.origin).href;
