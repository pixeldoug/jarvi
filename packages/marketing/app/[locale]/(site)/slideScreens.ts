/**
 * Where a carousel slide's pictures of the app are, for a locale. The pt-BR
 * ones sit in the slide's folder; the en-US ones (same file names, exported
 * from the English copies of the Figma frames) in its `en-US` folder.
 */
export function slideScreens(folder: string, locale: string) {
  return locale === 'en-US' ? `${folder}/en-US` : folder;
}
