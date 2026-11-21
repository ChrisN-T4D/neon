import React from 'react';
import { createRoot } from 'react-dom/client';
import '@docx-editor.dev/core/styles/editor.css';
import './app.css';
import App from './App.jsx';
// theme is set before the first paint so there is no white flash
const root = document.documentElement; root.dataset.theme = localStorage.getItem('wb.theme') || 'dark';
createRoot(document.getElementById('root')).render(<App />);
