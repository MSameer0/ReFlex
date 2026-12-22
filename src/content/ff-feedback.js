(function() {
    'use strict';

    let _submitConfirmTimer = null;

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function initAutoFill() {
        if (!isUiEnabled()) return;
        if (!location.href.toLowerCase().includes('feedbackquestions')) return;
        if (document.getElementById('ff-autofill-panel')) return;

        // Find the specific form container for the feedback questions
        const form = document.querySelector('form[action*="SubmitFeedback" i]');
        if (!form) return;
        
        const targetContainer = form.querySelector('.m-portlet__body');
        if (!targetContainer) return;

        // Create Panel
        const panel = document.createElement('div');
        panel.id = 'ff-autofill-panel';
        panel.className = 'ff-autofill-panel m-alert m-alert--icon alert fade show';

        panel.innerHTML = `
            <div class="ff-af-row">
                <strong class="ff-af-title">ReFlex Auto-Fill</strong>
                <div class="ff-af-actions">
                    <button type="button" class="ff-af-btn ff-af-strong-agree" id="ff-btn-strongly-agree">
                        <i class="la la-check" aria-hidden="true"></i><span>Strongly Agree</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-agree" id="ff-btn-agree">
                        <i class="la la-check" aria-hidden="true"></i><span>Agree</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-random" id="ff-btn-random">
                        <i class="la la-magic" aria-hidden="true"></i><span>Random</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-disagree" id="ff-btn-disagree">
                        <i class="la la-close" aria-hidden="true"></i><span>Disagree</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-strong-disagree" id="ff-btn-strongly-disagree">
                        <i class="la la-close" aria-hidden="true"></i><span>Strongly Disagree</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-clear" id="ff-btn-clear">
                        <i class="la la-eraser" aria-hidden="true"></i><span>Clear</span>
                    </button>
                    <button type="button" class="ff-af-btn ff-af-submit" id="ff-btn-submit">
                        <span>Submit</span>
                    </button>
                </div>
            </div>
        `;

        targetContainer.insertBefore(panel, targetContainer.firstChild);

        const submitBtnEl = document.getElementById('ff-btn-submit');
        function resetSubmitConfirm() {
            clearTimeout(_submitConfirmTimer);
            _submitConfirmTimer = null;
            if (!submitBtnEl || !submitBtnEl.isConnected) return;
            submitBtnEl.classList.remove('is-confirming');
            submitBtnEl.innerHTML = '<span>Submit</span>';
            submitBtnEl.removeAttribute('aria-label');
        }

        // Helper to select radios (scoped to the feedback form rather than full document)
        function autoFillOption(choiceFunc) {
            resetSubmitConfirm();
            const root = form.isConnected ? form : document;
            const questions = root.querySelectorAll('.m-list-timeline__item');
            
            questions.forEach(q => {
                const radios = q.querySelectorAll('input[type="radio"]');
                if (radios.length === 5) {
                    const targetIndex = choiceFunc();
                    if (targetIndex >= 0 && targetIndex < 5) {
                        radios[targetIndex].checked = true;
                        radios[targetIndex].dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            });
        }

        // Strongly Agree
        document.getElementById('ff-btn-strongly-agree').addEventListener('click', () => {
            autoFillOption(() => 0);
        });

        // Agree
        document.getElementById('ff-btn-agree').addEventListener('click', () => {
            autoFillOption(() => 1);
        });

        // Disagree
        document.getElementById('ff-btn-disagree').addEventListener('click', () => {
            autoFillOption(() => 3);
        });

        // Strongly Disagree
        document.getElementById('ff-btn-strongly-disagree').addEventListener('click', () => {
            autoFillOption(() => 4);
        });

        // Random Mix
        document.getElementById('ff-btn-random').addEventListener('click', () => {
            autoFillOption(() => {
                const rand = Math.random();
                if (rand < 0.35) return 0;      // 35% Strongly Agree
                else if (rand < 0.80) return 1; // 45% Agree
                else if (rand < 0.93) return 2; // 13% Uncertain
                else if (rand < 0.99) return 3; // 6% Dissatisfied
                else return 4;                  // 1% Strongly Disagree
            });
        });

        // Clear (works on any radio group >= 2 options)
        document.getElementById('ff-btn-clear').addEventListener('click', () => {
            resetSubmitConfirm();
            const root = form.isConnected ? form : document;
            const questions = root.querySelectorAll('.m-list-timeline__item');
            questions.forEach(q => {
                const radios = q.querySelectorAll('input[type="radio"]');
                if (radios.length >= 2) {
                    radios.forEach(r => { 
                        r.checked = false; 
                        r.dispatchEvent(new Event('change', { bubbles: true }));
                    });
                }
            });
        });

        // Submit (2-step inline confirmation matching GPA Planner Reset pattern)
        submitBtnEl.addEventListener('click', () => {
            if (!submitBtnEl.classList.contains('is-confirming')) {
                submitBtnEl.classList.add('is-confirming');
                submitBtnEl.innerHTML = '<span>Confirm?</span>';
                submitBtnEl.setAttribute('aria-label', 'Click again to confirm feedback submission');
                clearTimeout(_submitConfirmTimer);
                _submitConfirmTimer = setTimeout(resetSubmitConfirm, 3000);
                return;
            }
            resetSubmitConfirm();
            const activeForm = form.isConnected ? form : document.querySelector('form[action*="SubmitFeedback" i]');
            if (activeForm) {
                const submitControl = activeForm.querySelector('button[type="submit"], input[type="submit"]');
                if (submitControl) {
                    submitControl.click();
                } else if (typeof activeForm.requestSubmit === 'function') {
                    activeForm.requestSubmit();
                } else {
                    activeForm.submit();
                }
            }
        });
    }

    let feedbackObserver = null;
    let observedTarget = null;

    function runFeedback() {
        if (!isUiEnabled()) {
            tearDownFeedback();
            return;
        }
        if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
        if (!location.href.toLowerCase().includes('feedbackquestions')) {
            tearDownFeedback();
            return;
        }

        initAutoFill();
        const target = document.querySelector('.m-content, #m-content, .m-body') || document.body;
        if (!target) return;

        if (feedbackObserver && observedTarget === target && observedTarget.isConnected) return;
        if (feedbackObserver) {
            feedbackObserver.disconnect();
            feedbackObserver = null;
        }

        observedTarget = target;
        feedbackObserver = new MutationObserver(() => {
            if (!isUiEnabled() || !location.href.toLowerCase().includes('feedbackquestions')) {
                tearDownFeedback();
                return;
            }
            if (document.getElementById('ff-autofill-panel')) return;
            initAutoFill();
        });
        feedbackObserver.observe(target, { childList: true, subtree: true });
    }

    function tearDownFeedback() {
        clearTimeout(_submitConfirmTimer);
        _submitConfirmTimer = null;
        if (feedbackObserver) {
            feedbackObserver.disconnect();
            feedbackObserver = null;
        }
        observedTarget = null;
        document.getElementById('ff-autofill-panel')?.remove();
    }

    window.ffRunFeedback = runFeedback;
    window.ffTearDownFeedback = tearDownFeedback;

    if (isUiEnabled() && !(window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) && location.href.toLowerCase().includes('feedbackquestions')) {
        if (document.body) {
            runFeedback();
        } else {
            document.addEventListener('DOMContentLoaded', runFeedback);
        }
    }
})();
