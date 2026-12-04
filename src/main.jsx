import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

// Without this, any render error unmounts the whole tree and leaves a blank page
// with nothing but a console message. Show what broke instead.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Coaster Ranker crashed:', error, info)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="cr-error-shell">
        <div className="cr-error-card">
          <h1 className="cr-section-title">Something broke</h1>
          <p className="cr-section-lead">
            Your ranking progress is saved. Reload the page to pick up where you left off.
          </p>
          <pre className="cr-error-trace">
            {String(
              this.state.error
              && (this.state.error.stack || this.state.error.message || this.state.error)
            )}
          </pre>
          <button
            type="button"
            className="cr-btn cr-btn-primary"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      </div>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
