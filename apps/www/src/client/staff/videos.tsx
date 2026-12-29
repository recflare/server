/**
 * Videos (ported from the previous client): upload a video for the in-game remote video screen, and
 * keep the list of what you uploaded.
 *
 * `storage` only SIGNS the upload (`POST /upload/video`, developer tokens only); the file goes from
 * this page straight to the bucket with the presigned `PUT` it hands back, so a large video never
 * crosses a server. `cdn` then serves it at the link shown here. `storage` records who it issued
 * each upload to, and the page reports back when the `PUT` is done so that record learns the
 * file's size. That record is what the list is read from: the signed-in developer's own uploads,
 * each with its link and a delete (`GET /files`, `DELETE /files/:id`).
 */
import { Clapperboard, Copy, Trash2, Upload } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { RelativeTime } from '@/components/app/data'
import { ErrorState, ErrorText, ListSkeleton, SuccessText } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'

import { ConfirmButton } from './common'
import { Page, PageHeader, Panel, PanelBody, PanelEmpty } from './kit'

import type { FormEvent } from 'react'

/** What `storage` hands back for a signed upload. */
interface Issued {
	uploadUrl: string
	key: string
	contentType: string
}

/** One of the caller's uploads, as `storage`'s `GET /files` lists it. */
export interface UploadedFile {
	id: number
	key: string
	filename: string
	size: number
	createdAt: string
}

export const VIDEO_ACCEPT = '.mp4,.m4v,.webm,.mov,video/mp4,video/webm,video/quicktime'

/** A byte count at the precision anyone reads one at: `512 KB`, `1.4 GB`. */
export function formatSize(bytes: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit++
	}
	return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** PUT `file` to the presigned URL, reporting 0..100 as bytes go out. */
function putFile(
	url: string,
	file: File,
	contentType: string,
	onProgress: (percent: number) => void
): Promise<void> {
	return new Promise((resolve, reject) => {
		// XMLHttpRequest rather than fetch: only it reports upload progress.
		const xhr = new XMLHttpRequest()
		xhr.open('PUT', url)
		// Must be exactly what was signed: the signature binds it.
		xhr.setRequestHeader('content-type', contentType)
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
		}
		xhr.onload = () =>
			xhr.status >= 200 && xhr.status < 300
				? resolve()
				: reject(new Error(`The upload was refused (${xhr.status}). The link may have expired.`))
		// A blocked cross-origin PUT has no status to report, and the usual cause is the bucket's
		// CORS rule not allowing this origin: say so rather than "network error".
		xhr.onerror = () =>
			reject(
				new Error(
					"The upload couldn't reach the bucket. Check your connection and that the bucket allows PUT from this site (CORS)."
				)
			)
		xhr.send(file)
	})
}

function copyLink(link: string) {
	navigator.clipboard?.writeText(link).then(
		() => toast.success('Link copied.'),
		() => toast.error("Couldn't copy.")
	)
}

export function VideosPage() {
	const { hosts } = useConfig()
	const [files, setFiles] = useState<UploadedFile[] | null>(null)
	const [listError, setListError] = useState<string | null>(null)

	const load = useCallback(async () => {
		try {
			const res = await call<{ files?: UploadedFile[] }>(`${hosts.storage}/files`, { auth: true })
			setFiles(Array.isArray(res.files) ? res.files : [])
			setListError(null)
		} catch (e) {
			setListError(messageOf(e))
		}
	}, [hosts.storage])
	useEffect(() => {
		void load()
	}, [load])

	return (
		<Page>
			<PageHeader
				title="Videos"
				description="Videos for in-game screens. Anyone with the link can watch."
				badges={
					files ? (
						<Badge variant="secondary" className="tabular-nums">
							{files.length.toLocaleString()} {files.length === 1 ? 'upload' : 'uploads'}
						</Badge>
					) : null
				}
			/>
			<Panel title="Upload a video" description=".mp4, .m4v, .webm and .mov are accepted.">
				<UploadForm onUploaded={() => void load()} />
			</Panel>
			<Panel flush title="Your uploads" description="Deleting a video stops its link working.">
				{listError ? (
					<PanelBody>
						<ErrorState
							title="Couldn't load your uploads"
							error={listError}
							onRetry={() => void load()}
						/>
					</PanelBody>
				) : files === null ? (
					<PanelBody>
						<ListSkeleton />
					</PanelBody>
				) : files.length === 0 ? (
					<PanelEmpty icon={Clapperboard}>You haven&apos;t uploaded anything yet.</PanelEmpty>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Video</TableHead>
								<TableHead>Size</TableHead>
								<TableHead>Uploaded</TableHead>
								<TableHead className="text-right">Actions</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{files.map((f) => {
								const link = `${hosts.cdn}/${f.key}`
								return (
									<TableRow key={f.id}>
										<TableCell>
											<a href={link} target="_blank" rel="noreferrer" className="font-medium">
												{f.filename}
											</a>
										</TableCell>
										<TableCell className="tabular-nums">{formatSize(f.size)}</TableCell>
										<TableCell>
											<RelativeTime iso={f.createdAt} />
										</TableCell>
										<TableCell>
											<span className="flex justify-end gap-2">
												<Button size="sm" variant="outline" onClick={() => copyLink(link)}>
													<Copy /> Copy link
												</Button>
												<ConfirmButton
													label={
														<>
															<Trash2 /> Delete
														</>
													}
													title={`Delete ${f.filename}?`}
													description="Its link stops working everywhere it's used."
													confirmLabel="Delete video"
													pendingLabel="Deleting…"
													onConfirm={async () => {
														try {
															await call(`${hosts.storage}/files/${f.id}`, {
																method: 'DELETE',
																auth: true,
															})
															setFiles((current) => current?.filter((x) => x.id !== f.id) ?? null)
															toast.success('Video deleted.')
														} catch (e) {
															toast.error(messageOf(e))
														}
													}}
												/>
											</span>
										</TableCell>
									</TableRow>
								)
							})}
						</TableBody>
					</Table>
				)}
			</Panel>
		</Page>
	)
}

function UploadForm({ onUploaded }: { onUploaded: () => void }) {
	const { hosts } = useConfig()
	const [file, setFile] = useState<File | null>(null)
	/** remounts the file input, which is the only way to clear it */
	const [round, setRound] = useState(0)
	const [progress, setProgress] = useState<number | null>(null)
	const [link, setLink] = useState('')
	const [error, setError] = useState<string | null>(null)
	const uploading = progress !== null

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (!file || uploading) return
		setError(null)
		setLink('')
		setProgress(0)
		try {
			const issued = await call<Issued>(`${hosts.storage}/upload/video`, {
				auth: true,
				body: { json: { filename: file.name } },
			})
			await putFile(issued.uploadUrl, file, issued.contentType, setProgress)
			// Tell `storage` it landed, so its record also says how big. The video is already up, so a
			// failure here must not read as a failed upload: the record just stays "issued".
			await call(`${hosts.storage}/upload/video/complete`, {
				auth: true,
				body: { json: { key: issued.key } },
			}).catch(() => undefined)
			setLink(`${hosts.cdn}/${issued.key}`)
			setFile(null)
			setRound((n) => n + 1)
			onUploaded()
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setProgress(null)
		}
	}

	return (
		<form onSubmit={(e) => void submit(e)} className="grid gap-4">
			<LabeledField label="Video file" htmlFor="video-upload-file">
				<Input
					key={round}
					id="video-upload-file"
					type="file"
					accept={VIDEO_ACCEPT}
					disabled={uploading}
					onChange={(e) => setFile(e.target.files?.[0] ?? null)}
				/>
			</LabeledField>
			{uploading ? (
				<div className="grid gap-2">
					<Progress value={progress} aria-label="Upload progress" />
					<span className="text-sm text-muted-foreground">Uploading… {progress}%</span>
				</div>
			) : null}
			<ErrorText>{error}</ErrorText>
			{link ? (
				<div className="grid gap-2">
					<SuccessText>Uploaded. This is its link:</SuccessText>
					<div className="flex gap-2">
						<Input
							readOnly
							value={link}
							aria-label="Video link"
							onFocus={(e) => e.currentTarget.select()}
						/>
						<Button type="button" variant="outline" onClick={() => copyLink(link)}>
							<Copy /> Copy link
						</Button>
					</div>
				</div>
			) : null}
			<div>
				<Button type="submit" disabled={!file || uploading}>
					{uploading ? <Spinner aria-hidden /> : <Upload />}{' '}
					{uploading ? 'Uploading…' : 'Upload video'}
				</Button>
			</div>
		</form>
	)
}
