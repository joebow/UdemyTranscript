document.addEventListener('DOMContentLoaded', function () {
    // Elements
    const loadStructureBtn = document.getElementById('load-structure');
    const startCaptureBtn = document.getElementById('start-capture');
    const stopRecordingBtn = document.getElementById('stop-recording');
    const downloadTranscriptsBtn = document.getElementById('download-transcripts');
    const clearTranscriptsBtn = document.getElementById('clear-transcripts');

    const mainControls = document.getElementById('main-controls');
    const statusDiv = document.getElementById('status');
    const progressContainer = document.getElementById('progress-container');
    const progressText = document.getElementById('progress-text');
    const progressCount = document.getElementById('progress-count');
    const progressFill = document.getElementById('progress-fill');
    const currentItem = document.getElementById('current-item');

    const statsDiv = document.getElementById('stats');
    const sectionCountEl = document.getElementById('section-count');
    const lectureCountEl = document.getElementById('lecture-count');

    const sectionSelectionDiv = document.getElementById('section-selection');
    const sectionsListContainer = document.getElementById('sections-list');
    const selectAllCheckbox = document.getElementById('select-all-sections');

    // Initialize
    initializePopup();

    function initializePopup() {
        showStatus('正在檢查擴充功能狀態...', 'info');

        chrome.runtime.sendMessage({ action: 'getRecordingStatus' }, function (response) {
            if (chrome.runtime.lastError) {
                showStatus('擴充功能錯誤: ' + chrome.runtime.lastError.message, 'error');
                return;
            }

            const status = response || {};

            // State: Currently Recording
            if (status.isRecording) {
                setUIState('recording');
                if (status.progress) updateProgress(status.progress);
                return;
            }

            // Check storage for state
            chrome.storage.local.get(['transcriptData', 'courseData'], function (result) {
                const transcriptData = result.transcriptData || {};
                const courseData = result.courseData;
                const hasData = Object.keys(transcriptData).length > 0;

                if (hasData) {
                    // We have some data, show download UI
                    setUIState('finished');
                    updateStats(transcriptData);

                    // Also allow user to load structure again if they want to get more?
                    // For now, let's keep it simple. If data exists, show download.
                    // If they want to start over, they assume 'clear data'.
                    // But to be flexible, we can show the structure UI too?
                    // User asked for: List content -> Select -> Download one zip.
                    // If we are finished, we show download button.
                } else if (courseData && courseData.sections) {
                    // We have structure but no transcripts yet (Step 2)
                    setUIState('structure-loaded');
                    renderSectionList(courseData.sections, {});
                } else {
                    // Nothing loaded (Step 1)
                    setUIState('initial');
                }
            });
        });
    }

    // --- UI State Management ---
    function setUIState(state) {
        // Hide all first
        loadStructureBtn.classList.add('hidden');
        startCaptureBtn.classList.add('hidden');
        stopRecordingBtn.classList.add('hidden');
        downloadTranscriptsBtn.classList.add('hidden');
        clearTranscriptsBtn.classList.add('hidden');

        statusDiv.classList.add('hidden');
        progressContainer.classList.add('hidden');
        statsDiv.classList.add('hidden');
        sectionSelectionDiv.classList.add('hidden');

        switch (state) {
            case 'initial':
                loadStructureBtn.classList.remove('hidden');
                mainControls.classList.remove('hidden');
                showStatus('請點擊「載入課程列表」以開始', 'info');
                break;

            case 'structure-loaded':
                startCaptureBtn.classList.remove('hidden');
                sectionSelectionDiv.classList.remove('hidden');
                mainControls.classList.remove('hidden');
                showStatus('請勾選章節，然後點擊「開始擷取」', 'success');
                break;

            case 'recording':
                stopRecordingBtn.classList.remove('hidden');
                progressContainer.classList.remove('hidden');
                mainControls.classList.remove('hidden');
                showStatus('正在擷取中... 請勿關閉此頁面', 'info');
                break;

            case 'finished':
                downloadTranscriptsBtn.classList.remove('hidden');
                clearTranscriptsBtn.classList.remove('hidden');
                statsDiv.classList.remove('hidden');
                mainControls.classList.remove('hidden');
                // We don't show section selection again here, assume "Download One ZIP" means download what we have.
                break;
        }
    }

    // --- Event Listeners ---

    // Step 1: Load Structure
    loadStructureBtn.addEventListener('click', function () {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            if (!tabs[0] || !tabs[0].url.includes('udemy.com')) {
                showStatus('請先開啟 Udemy 課程頁面', 'error');
                return;
            }

            showStatus('正在讀取課程目錄...', 'info');

            injectContentScript(tabs[0].id, () => {
                chrome.runtime.sendMessage({
                    action: 'fetchStructure',
                    courseTab: tabs[0].id
                }, response => {
                    if (chrome.runtime.lastError || !response.success) {
                        showStatus('載入失敗: ' + (response?.error || '未知錯誤'), 'error');
                        return;
                    }

                    // Success
                    setUIState('structure-loaded');
                    renderSectionList(response.courseData.sections, {});
                });
            });
        });
    });

    // Step 2: Start Capture
    startCaptureBtn.addEventListener('click', function () {
        if (this.disabled) return;

        const selectedIndices = getSelectedIndices();
        if (selectedIndices.length === 0) {
            showStatus('請至少選擇一個章節', 'error');
            return;
        }

        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            showStatus('正在啟動擷取...', 'info');

            chrome.runtime.sendMessage({
                action: 'startRecording',
                courseTab: tabs[0].id,
                courseId: null, // Let background recover it
                selectedIndices: selectedIndices
            }, response => {
                if (!response.success) {
                    showStatus('啟動失敗: ' + response.error, 'error');
                    return;
                }
                setUIState('recording');
                updateProgress({ current: 0, total: 0 });
            });
        });
    });

    // Step 3: Download
    downloadTranscriptsBtn.addEventListener('click', async function () {
        await createAndDownloadZip();
    });

    stopRecordingBtn.addEventListener('click', function () {
        chrome.runtime.sendMessage({ action: 'stopRecording' });
    });

    clearTranscriptsBtn.addEventListener('click', function () {
        if (confirm('確定清除資料並重新開始嗎？')) {
            chrome.runtime.sendMessage({ action: 'clearTranscriptData' }, () => {
                initializePopup();
            });
        }
    });

    // --- Helpers ---

    function renderSectionList(sections, transcriptData) {
        sectionsListContainer.innerHTML = '';

        sections.forEach((section, index) => {
            const itemDiv = document.createElement('div');
            itemDiv.className = 'section-item';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.dataset.index = index;
            checkbox.checked = true;
            checkbox.addEventListener('change', updateStartButtonState);

            const label = document.createElement('span');
            let displayName = section.section;
            if (!displayName.match(/^(Section|Chapter)\s*\d+/i)) {
                displayName = `Section ${index + 1}: ${displayName}`;
            }
            label.textContent = displayName;

            itemDiv.appendChild(checkbox);
            itemDiv.appendChild(label);
            sectionsListContainer.appendChild(itemDiv);
        });
        updateSelectAllState();
    }

    selectAllCheckbox.addEventListener('change', function () {
        const checkboxes = sectionsListContainer.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach(cb => cb.checked = this.checked);
        updateStartButtonState();
    });

    function updateSelectAllState() {
        const checkboxes = sectionsListContainer.querySelectorAll('input[type="checkbox"]');
        if (checkboxes.length === 0) return;
        const allChecked = Array.from(checkboxes).every(cb => cb.checked);
        selectAllCheckbox.checked = allChecked;
        selectAllCheckbox.indeterminate = !allChecked && Array.from(checkboxes).some(cb => cb.checked);
    }

    function getSelectedIndices() {
        const checkboxes = sectionsListContainer.querySelectorAll('input[type="checkbox"]');
        return Array.from(checkboxes)
            .filter(cb => cb.checked)
            .map(cb => parseInt(cb.dataset.index));
    }

    function updateStartButtonState() {
        const count = getSelectedIndices().length;
        startCaptureBtn.disabled = count === 0;
        startCaptureBtn.style.opacity = count === 0 ? '0.5' : '1';
        updateSelectAllState();
    }

    function updateStats(transcriptData) {
        let sCount = Object.keys(transcriptData).length;
        let lCount = 0;
        for (let s in transcriptData) lCount += Object.keys(transcriptData[s]).length;
        sectionCountEl.textContent = sCount;
        lectureCountEl.textContent = lCount;
    }

    function showStatus(msg, type) {
        statusDiv.textContent = msg;
        statusDiv.className = 'status ' + type;
        statusDiv.classList.remove('hidden');
    }

    function updateProgress(p) {
        progressText.textContent = `擷取中... `;
        progressCount.textContent = `${p.current} / ${p.total}`;
        const pct = p.total > 0 ? (p.current / p.total) * 100 : 0;
        progressFill.style.width = pct + '%';
        if (p.currentItem) currentItem.textContent = p.currentItem;
    }

    function injectContentScript(tabId, callback) {
        chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ['content.js']
        }, () => {
            if (chrome.runtime.lastError) console.log(chrome.runtime.lastError.message);
            setTimeout(callback, 200);
        });
    }

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === 'progressUpdate') {
            // Optionally update live stats here
        } else if (msg.action === 'recordingComplete' || msg.action === 'recordingStopped') {
            initializePopup(); // Refresh to 'finished' state
        }
    });

    // ZIP Creation Logic - Download Everything Captured
    async function createAndDownloadZip() {
        try {
            showStatus('正在打包 ZIP...', 'info');
            const storage = await chrome.storage.local.get(['transcriptData', 'courseData', 'courseName']);
            const transcripts = storage.transcriptData || {};
            const structure = storage.courseData;
            const safeName = (storage.courseName || 'udemy_course').replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);

            if (!structure) { showStatus('無資料可下載', 'error'); return; }

            const zip = new JSZip();
            let globalIdx = 1;
            let filesAdded = 0;

            structure.sections.forEach((section, index) => {
                const sectionData = transcripts[section.section];
                // Even if no lectures captured in this section, we might want to skip it?
                // Since user Selected chapters, if a chapter is selected but has NO data -> odd.
                // But if we only captured selected chapters, 'transcripts' only contains those keys.

                if (!sectionData) return; // Skip non-captured sections

                let folderName = section.section.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);
                if (!folderName.match(/^(Section|Chapter)\s*\d+/i)) {
                    folderName = `Section ${index + 1} - ${folderName}`;
                }
                const folder = zip.folder(folderName);

                section.lectures.forEach(lecture => {
                    const text = sectionData[lecture.title];

                    // Only save if we have text (i.e. it was selected and processed)
                    if (text) {
                        let fname = `${globalIdx}. ${lecture.title.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100)}.txt`;
                        let content = `# ${lecture.title}\nSection: ${section.section}\n\n`;
                        text.forEach(l => content += l + '\n');
                        folder.file(fname, content);
                        filesAdded++;
                    }
                    // Still increment global index? 
                    // If user selects Chapter 1 and Chapter 5.
                    // Should Chapter 5 start at index 101? or index (count of ch1 + 1)?
                    // Usually continuous index is preferred for the FILE LIST itself.
                    // Let's increment ONLY if we processed it? 
                    // No, let's just increment for every file added.
                    if (text) globalIdx++;
                });
            });

            if (filesAdded === 0) {
                showStatus('沒有可下載的檔案', 'error');
                return;
            }

            const blob = await zip.generateAsync({ type: 'blob' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${safeName}.zip`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);

            showStatus('下載完成', 'success');
            setTimeout(() => statusDiv.classList.add('hidden'), 3000);

        } catch (e) {
            showStatus('下載失敗: ' + e.message, 'error');
        }
    }
});
