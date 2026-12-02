import { useCallback, useEffect, useState } from 'react'

import { call, useAction, where } from './api'

/**
 * Developer-only: upload a video for the developer remote-video screen.
 *
 * `storage` only SIGNS the upload (`POST /upload/video`, developer tokens only); the file goes
 * from this page straight to R2 with the presigned `PUT` it hands back, so a large video never
 * crosses a Worker. The `cdn` worker then serves it at `/video/<name>`, the URL shown here.
 * `storage` records who it issued each upload to (its `file` table); the page reports back when
 * the `PUT` is done so that record learns the file's size. That record is also what the list
 * under the form is read from: the signed-in developer's own uploads, each with its link and a
 * delete (`GET /files`, `DELETE /files/:id`).
 * `XMLHttpRequest` rather than `fetch` because only it reports upload progress.
 */

interface Issued {
	uploadUrl: string
	key: string
	contentType: string
}

/** One of the caller's uploads, as `storage`'s `GET /files` lists it. */
interface UploadedFile {
	id: number
	key: string
	filename: string
	size: number
	createdAt: string
}

/** A byte count at the precision anyone reads one at: `512 KB`, `1.4 GB`. */
function formatSize(bytes: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit++
	}
	return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** PUT `file` to the presigned URL, reporting 0..1 as bytes go out. */
function putFile(
	url: string,
	file: File,
	contentType: string,
	onProgress: (fraction: number) => void
): Promise<void> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest()
		xhr.open('PUT', url)
		// Must be exactly what www signed — the signature binds it.
		xhr.setRequestHeader('content-type', contentType)
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) onProgress(e.loaded / e.total)
		}
		xhr.onload = () =>
			xhr.status >= 200 && xhr.status < 300
				? resolve()
				: reject(new Error(`The upload was refused (${xhr.status}). The link may have expired.`))
		// A blocked cross-origin PUT has no status to report, and the usual cause is the bucket's
		// CORS rule not allowing this origin — say so rather than "network error".
		xhr.onerror = () =>
			reject(
				new Error(
					'The upload could not reach the bucket. Check your connection, and that the bucket allows PUT from this site (CORS).'
				)
			)
		xhr.send(file)
	})
}

export function VideoUploadForm() {
	const [file, setFile] = useState<File | null>(null)
	const [progress, setProgress] = useState<number | null>(null)
	const [url, setUrl] = useState('')
	const { pending, error, done, run } = useAction()
	const [files, setFiles] = useState<UploadedFile[] | null>(null)
	const [listError, setListError] = useState('')
	const [deleting, setDeleting] = useState<number | null>(null)

	const loadFiles = useCallback(async () => {
		try {
			const { files } = await call<{ files: UploadedFile[] }>(`${where().storage}/files`, {
				authed: true,
			})
			setFiles(files)
			setListError('')
		} catch (err) {
			setListError(err instanceof Error ? err.message : String(err))
		}
	}, [])

	useEffect(() => {
		void loadFiles()
	}, [loadFiles])

	const remove = async (target: UploadedFile) => {
		if (!confirm(`Delete ${target.filename}? Its link will stop working.`)) return
		setDeleting(target.id)
		try {
			await call(`${where().storage}/files/${target.id}`, { method: 'DELETE', authed: true })
			setFiles((current) => current?.filter((f) => f.id !== target.id) ?? null)
			setListError('')
		} catch (err) {
			setListError(err instanceof Error ? err.message : String(err))
		} finally {
			setDeleting(null)
		}
	}

	return (
		<section className="card">
			<h2>Video upload</h2>
			<p className="muted">
				Upload a video for the developer remote-video screen. .mp4, .m4v, .webm and .mov are
				accepted. Anyone with the link can watch it once it is up, so only upload what you mean to
				share.
			</p>
			<form
				onSubmit={(e) => {
					e.preventDefault()
					if (!file) return
					setUrl('')
					void run(async () => {
						try {
							setProgress(0)
							const issued = await call<Issued>(`${where().storage}/upload/video`, {
								authed: true,
								json: { filename: file.name },
							})
							await putFile(issued.uploadUrl, file, issued.contentType, setProgress)
							// Tell `storage` it landed, so its record of who uploaded what also says how
							// big. The video is already up, so a failure here must not read as a failed
							// upload — the record just stays "issued".
							await call(`${where().storage}/upload/video/complete`, {
								authed: true,
								json: { key: issued.key },
							}).catch(() => undefined)
							const link = `${where().cdn}/${issued.key}`
							setUrl(link)
							setFile(null)
							void loadFiles()
							return 'Uploaded.'
						} finally {
							setProgress(null)
						}
					})
				}}
			>
				<label>
					Video file
					<input
						key={done}
						type="file"
						accept=".mp4,.m4v,.webm,.mov,video/mp4,video/webm,video/quicktime"
						required
						onChange={(e) => setFile(e.target.files?.[0] ?? null)}
					/>
				</label>
				{progress !== null && (
					<progress value={progress} max={1}>
						{Math.round(progress * 100)}%
					</progress>
				)}
				{error && <p className="error">{error}</p>}
				{done && <p className="ok">{done}</p>}
				{url && (
					<p>
						<input type="text" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
						<button type="button" onClick={() => void navigator.clipboard.writeText(url)}>
							Copy link
						</button>
					</p>
				)}
				<button type="submit" disabled={pending || !file}>
					{pending ? 'Uploading…' : 'Upload'}
				</button>
			</form>
			<h3>Your uploads</h3>
			{listError && <p className="error">{listError}</p>}
			{files === null ? (
				listError ? null : (
					<p className="muted">Loading…</p>
				)
			) : files.length === 0 ? (
				<p className="muted">You haven’t uploaded anything.</p>
			) : (
				<ul className="studio-access-list">
					{files.map((f) => {
						const link = `${where().cdn}/${f.key}`
						return (
							<li key={f.id} className="studio-access-row">
								<span>
									<a href={link} target="_blank" rel="noreferrer">
										<strong>{f.filename}</strong>
									</a>
									<span className="muted">
										{' '}
										· {formatSize(f.size)} · {new Date(f.createdAt).toLocaleDateString()}
									</span>
								</span>
								<span>
									<button type="button" onClick={() => void navigator.clipboard.writeText(link)}>
										Copy link
									</button>{' '}
									<button type="button" disabled={deleting !== null} onClick={() => void remove(f)}>
										{deleting === f.id ? 'Deleting…' : 'Delete'}
									</button>
								</span>
							</li>
						)
					})}
				</ul>
			)}
		</section>
	)
}
