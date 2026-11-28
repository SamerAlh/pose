// js/utils.js - Utility functions for the pose estimation app

import { store } from './store.js';
import { toast } from './toast.js';

/**
 * Initialize keyboard shortcuts for the application
 */
export function initKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        // Ignore if typing in an input field
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
            return;
        }

        switch (e.key.toLowerCase()) {
            case ' ': // Space - Play/Pause video
                e.preventDefault();
                if (!store.isCamera && store.els.video) {
                    const v = store.els.video;
                    if (v.paused) {
                        v.play().catch(() => { });
                        toast('▶️ Playing');
                    } else {
                        v.pause();
                        toast('⏸️ Paused');
                    }
                }
                break;

            case 'a': // Toggle angles overlay
                e.preventDefault();
                if (store.els.toggleAnglesBtn) {
                    store.els.toggleAnglesBtn.click();
                }
                break;

            case 'r': // Toggle recording
                e.preventDefault();
                if (store.els.recordBtn && !store.els.recordBtn.disabled) {
                    store.els.recordBtn.click();
                }
                break;

            case 'l': // Toggle learning
                e.preventDefault();
                if (store.els.learnBtn && !store.els.learnBtn.disabled) {
                    store.els.learnBtn.click();
                }
                break;

            case 'escape': // Close modals
                e.preventDefault();
                if (store.els.analysisOverlay && store.els.analysisOverlay.style.display !== 'none') {
                    if (store.els.closeAnalysisBtn) {
                        store.els.closeAnalysisBtn.click();
                    }
                }
                if (store.els.filesPanel && store.els.filesPanel.style.display === 'block') {
                    store.els.filesPanel.style.display = 'none';
                }
                break;

            case 'h': // Show help
                e.preventDefault();
                showKeyboardHelp();
                break;
        }
    });

    console.log('⌨️ Keyboard shortcuts initialized');
}

/**
 * Show keyboard shortcuts help
 */
function showKeyboardHelp() {
    const shortcuts = [
        '⌨️ Keyboard Shortcuts:',
        'Space - Play/Pause video',
        'A - Toggle angle overlay',
        'R - Start/Stop recording',
        'L - Start/Stop learning',
        'H - Show this help',
        'Esc - Close modals'
    ];
    toast(shortcuts.join('\n'), 'info', 6000);
}

/**
 * Debounce function - limits how often a function can execute
 * @param {Function} func - Function to debounce
 * @param {number} wait - Milliseconds to wait
 * @returns {Function} Debounced function
 */
export function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

/**
 * Throttle function - ensures a function runs at most once per interval
 * @param {Function} func - Function to throttle
 * @param {number} wait - Milliseconds to wait between executions
 * @returns {Function} Throttled function
 */
export function throttle(func, wait) {
    let inThrottle;
    return function executedFunction(...args) {
        if (!inThrottle) {
            func.apply(this, args);
            inThrottle = true;
            setTimeout(() => inThrottle = false, wait);
        }
    };
}

/**
 * Format seconds into MM:SS format
 * @param {number} seconds - Time in seconds
 * @returns {string} Formatted time string
 */
export function formatTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Trigger file download in the browser
 * @param {Blob|string} data - Data to download
 * @param {string} filename - Name of file
 * @param {string} mimeType - MIME type of file
 */
export function downloadFile(data, filename, mimeType = 'text/plain') {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/**
 * Show confirmation dialog with modern styling
 * @param {string} message - Message to display
 * @returns {boolean} True if confirmed
 */
export function showConfirmDialog(message) {
    // For now, using native confirm - could be replaced with custom modal
    return confirm(message);
}

/**
 * Animate a number value over time
 * @param {number} start - Starting value
 * @param {number} end - Ending value
 * @param {number} duration - Duration in milliseconds
 * @param {Function} callback - Called with current value
 */
export function animateValue(start, end, duration, callback) {
    const startTime = performance.now();
    const change = end - start;

    function update(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);

        // Easing function (ease-out-cubic)
        const eased = 1 - Math.pow(1 - progress, 3);
        const current = start + change * eased;

        callback(current);

        if (progress < 1) {
            requestAnimationFrame(update);
        }
    }

    requestAnimationFrame(update);
}

/**
 * Copy text to clipboard
 * @param {string} text - Text to copy
 * @returns {Promise<boolean>} True if successful
 */
export async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        toast('📋 Copied to clipboard');
        return true;
    } catch (err) {
        console.error('Copy failed:', err);
        toast('Failed to copy', 'error');
        return false;
    }
}
