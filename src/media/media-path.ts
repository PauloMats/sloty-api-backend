/** Caminho relativo: cada aplicativo completa com o endereço da API que usa. */
export function mediaPath(key: string | null | undefined) {
  return key ? `/v1/media/${key}` : null;
}
