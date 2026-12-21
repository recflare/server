/** Whether a picked file is one of the picture types the game's image upload takes. */
export function isJpegOrPng(file: File) {
	return file.type === 'image/jpeg' || file.type === 'image/png'
}
