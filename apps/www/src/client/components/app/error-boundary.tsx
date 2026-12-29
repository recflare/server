import { Component } from 'react'

import { ErrorState } from './feedback'

import type { ErrorInfo, ReactNode } from 'react'

interface Props {
	children: ReactNode
	title?: string
	resetKey?: unknown
}

interface State {
	error: Error | null
}

/**
 * Stops one broken page or card from blanking the whole console: a render error below this point
 * shows the error state in place instead. `resetKey` clears the error when it changes (e.g. the
 * route), so moving to another page recovers without a reload.
 */
export class ErrorBoundary extends Component<Props, State> {
	override state: State = { error: null }

	static getDerivedStateFromError(error: Error): State {
		return { error }
	}

	override componentDidCatch(error: Error, info: ErrorInfo) {
		console.error('Caught by ErrorBoundary:', error, info.componentStack)
	}

	override componentDidUpdate(prev: Props) {
		if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null })
	}

	override render() {
		if (this.state.error)
			return (
				<ErrorState
					title={this.props.title ?? 'Something went wrong on this page'}
					error={this.state.error.message}
					onRetry={() => this.setState({ error: null })}
				/>
			)
		return this.props.children
	}
}
