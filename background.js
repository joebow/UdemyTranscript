// Initialize state
let recordingState = {
    isRecording: false,
    courseTab: null,
    courseData: null,
    transcriptData: {}, // Holds the text data
    errorCount: 0,
    maxErrors: 5,
    lastError: null,
    progress: {
        current: 0,
        total: 0,
        currentItem: ''
    }
};

// Listen for messages from popup or content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

    // Phase 1: Fetch Structure Only (此步驟只讀目錄，不抓字幕)
    if (message.action === 'fetchStructure') {
        const tabId = message.courseTab;

        if (!tabId) {
            sendResponse({ success: false, error: 'No tab ID provided' });
            return true;
        }

        // Reset state for new session
        recordingState.isRecording = false;
        recordingState.transcriptData = {};
        recordingState.courseData = null;
        recordingState.errorCount = 0;

        // Clear storage to prevent mixing old data
        chrome.storage.local.set({ transcriptData: {}, courseData: null, courseId: null });

        // Get Course ID from tab
        chrome.tabs.sendMessage(tabId, { action: 'getCourseStructure' }, async (response) => {
            if (chrome.runtime.lastError || !response || !response.success) {
                const error = response?.error || chrome.runtime.lastError?.message || 'Failed to connect to page';
                sendResponse({ success: false, error });
                return;
            }

            try {
                const courseId = response.courseId;
                const courseName = response.courseName;
                chrome.storage.local.set({ courseName: courseName });

                // Fetch Curriculum Structure
                const courseData = await fetchCourseCurriculum(courseId);
                recordingState.courseData = courseData;

                // IMPORTANT: Save structure AND ID immediately so we can recover if service worker sleeps
                chrome.storage.local.set({
                    courseData: courseData,
                    courseId: courseId
                });

                sendResponse({ success: true, courseData: courseData, courseId: courseId });
            } catch (error) {
                console.error('Fetch structure failed:', error);
                sendResponse({ success: false, error: error.message });
            }
        });
        return true; // Async response
    }

    // Phase 2: Start Recording (只抓取使用者選的章節)
    else if (message.action === 'startRecording') {
        console.log('Received startRecording request', message.selectedIndices);

        if (recordingState.isRecording) {
            sendResponse({ success: false, error: 'Already recording' });
            return true;
        }

        recordingState.isRecording = true;
        recordingState.courseTab = message.courseTab;
        recordingState.errorCount = 0;

        // --- ROBUST STATE RECOVERY (關鍵修復) ---
        // 如果 Service Worker 重啟了，記憶體變數會是空的。
        // 我們必須從 storage 讀回 courseId 和 courseData。

        const startAsync = async () => {
            let courseId = message.courseId; // Popup might send it, or we recover it
            let allCourseData = recordingState.courseData;

            if (!allCourseData || !courseId) {
                console.log('Memory state missing, attempting to restore from storage...');
                const storage = await chrome.storage.local.get(['courseData', 'courseId']);
                allCourseData = storage.courseData;
                courseId = storage.courseId || courseId;

                // Refresh memory state
                recordingState.courseData = allCourseData;
            }

            if (!allCourseData || !courseId) {
                recordingState.isRecording = false;
                sendResponse({ success: false, error: '無法讀取課程資料，請先執行「載入課程列表」' });
                return;
            }

            // Calculate target lectures based on selection
            let targetLectures = [];

            // selectedIndices is array of Section Indices (e.g., [0, 9])
            if (message.selectedIndices && message.selectedIndices.length > 0) {
                const selectedSet = new Set(message.selectedIndices);
                message.selectedIndices.forEach(sectionIndex => {
                    const section = allCourseData.sections[sectionIndex];
                    if (section && section.lectures) {
                        targetLectures = targetLectures.concat(section.lectures);
                    }
                });
            } else {
                // Fallback: take all if nothing selected (shouldn't happen in new UI)
                targetLectures = allCourseData.lectures;
            }

            if (!targetLectures || targetLectures.length === 0) {
                recordingState.isRecording = false;
                sendResponse({ success: false, error: '沒有可供擷取的課程 (選取的章節可能是空的)' });
                return;
            }

            recordingState.progress = {
                current: 0,
                total: targetLectures.length,
                currentItem: 'Starting...'
            };

            console.log(`Starting capture for ${targetLectures.length} lectures.`);

            // Start processing loop
            processLectures(courseId, targetLectures);
            sendResponse({ success: true });
        };

        startAsync();
        return true; // Return true for async response
    }

    else if (message.action === 'stopRecording') {
        const reason = message.reason || 'user request';
        stopRecording(reason);
        sendResponse({ success: true });
        return true;
    }

    else if (message.action === 'getRecordingStatus') {
        sendResponse({
            isRecording: recordingState.isRecording,
            errorCount: recordingState.errorCount,
            lastError: recordingState.lastError,
            progress: recordingState.progress
        });
        return true;
    }

    else if (message.action === 'clearTranscriptData') {
        chrome.storage.local.set({ transcriptData: {}, courseName: '', courseData: null, courseId: null }, () => {
            recordingState.transcriptData = {};
            recordingState.courseData = null;
            sendResponse({ success: true });
        });
        return true;
    }
});

// Fetch the entire course curriculum structure
async function fetchCourseCurriculum(courseId) {
    const pageSize = 500;
    let page = 1;
    let results = [];
    let hasMore = true;

    while (hasMore) {
        const apiUrl = `https://www.udemy.com/api-2.0/courses/${courseId}/subscriber-curriculum-items/?curriculum_types=chapter,lecture,quiz,practice&page_size=${pageSize}&page=${page}&fields[lecture]=title,object_index,id,asset&fields[chapter]=title,object_index`;

        const response = await fetch(apiUrl, {
            headers: { 'Accept': 'application/json, text/plain, */*' }
        });

        if (!response.ok) throw new Error(`API request failed with status ${response.status}`);
        const data = await response.json();
        results = results.concat(data.results);
        hasMore = !!data.next;
        page++;
    }

    // Process the flat list into structured data
    const courseData = { sections: [], lectures: [] };
    let currentSection = { section: 'Course Introduction', lectures: [] };
    let sectionCount = 0;

    for (const item of results) {
        if (item._class === 'chapter') {
            if (sectionCount > 0 || currentSection.lectures.length > 0) {
                courseData.sections.push(currentSection);
            }
            currentSection = { section: item.title, lectures: [] };
            sectionCount++;
        }
        else if (item._class === 'lecture') {
            const lectureInfo = {
                id: item.id,
                title: item.title,
                section: currentSection.section
            };
            currentSection.lectures.push(lectureInfo);
            courseData.lectures.push(lectureInfo);
        }
    }

    if (currentSection.lectures.length > 0 || sectionCount === 0) {
        courseData.sections.push(currentSection);
    }

    return courseData;
}

// Main processing loop - Accepts TARGET LIST of lectures
async function processLectures(courseId, lecturesToProcess) {
    const totalLectures = lecturesToProcess.length;
    let processedCount = 0;

    if (totalLectures === 0) {
        finishRecording();
        return;
    }

    for (const lecture of lecturesToProcess) {
        if (!recordingState.isRecording) {
            console.log('Recording stopped, halting lecture processing.');
            return;
        }

        try {
            const transcript = await fetchTranscriptForLecture(courseId, lecture.id);

            // Save the transcript
            const { section, title } = lecture;
            if (!recordingState.transcriptData[section]) {
                recordingState.transcriptData[section] = {};
            }
            recordingState.transcriptData[section][title] = transcript;

            // Save state to storage incrementally
            chrome.storage.local.set({
                transcriptData: recordingState.transcriptData,
                courseData: recordingState.courseData // Always keep the full structure saved
            });

            processedCount++;
            recordingState.progress.current = processedCount;
            recordingState.progress.total = totalLectures;
            recordingState.progress.currentItem = `${section} > ${title}`;

            console.log(`[${processedCount}/${totalLectures}] Successfully processed: ${title}`);

            chrome.runtime.sendMessage({
                action: 'progressUpdate',
                sectionTitle: section,
                lectureTitle: title,
                processedCount: processedCount,
                totalCount: totalLectures
            }).catch(() => { });

            if (recordingState.courseTab) {
                chrome.tabs.sendMessage(recordingState.courseTab, {
                    action: 'updateProgress',
                    sectionTitle: section,
                    lectureTitle: title,
                    processedCount: processedCount,
                    totalCount: totalLectures
                }).catch(() => { });
            }

        } catch (error) {
            console.error(`Failed to process lecture ${lecture.title}:`, error);
            recordingState.errorCount++;
            if (recordingState.errorCount >= recordingState.maxErrors) {
                stopRecording('Too many consecutive errors.');
                return;
            }
        }

        await new Promise(resolve => setTimeout(resolve, 300));
    }

    if (recordingState.isRecording) {
        finishRecording();
    }
}

async function fetchTranscriptForLecture(courseId, lectureId) {
    const lectureApiUrl = `https://www.udemy.com/api-2.0/users/me/subscribed-courses/${courseId}/lectures/${lectureId}/?fields[asset]=captions`;

    const response = await fetch(lectureApiUrl, { headers: { 'Accept': 'application/json, text/plain, */*' } });
    if (!response.ok) throw new Error(`Lecture API failed with status ${response.status}`);
    const data = await response.json();
    const captions = data?.asset?.captions;

    if (!captions || captions.length === 0) return ['[此課程無字幕]'];

    let vttUrl = captions.find(c => c.locale_id === 'zh_TW' || c.locale_id === 'zh_HK')?.url
        || captions.find(c => c.locale_id === 'en_US')?.url
        || captions.find(c => c.locale_id === 'en_GB')?.url
        || captions[0]?.url;

    if (!vttUrl) return ['[此課程無字幕]'];

    const vttResponse = await fetch(vttUrl);
    if (!vttResponse.ok) throw new Error(`VTT fetch failed with status ${vttResponse.status}`);
    const vttText = await vttResponse.text();
    return parseVtt(vttText);
}

function parseVtt(vttContent) {
    const lines = vttContent.split('\n');
    const transcriptLines = [];

    for (const line of lines) {
        if (line.startsWith('WEBVTT') || line.includes('-->') || line.trim() === '') continue;
        if (/^\d+$/.test(line.trim())) continue;
        let cleanLine = line.replace(/<[^>]+>/g, '').trim();
        cleanLine = cleanLine.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        if (cleanLine) transcriptLines.push(cleanLine);
    }

    const mergedLines = [];
    let buffer = '';
    for (const line of transcriptLines) {
        if (buffer) buffer += ' ' + line;
        else buffer = line;
        if (buffer.match(/[.?!。？！"]$/) || buffer.length > 150) {
            mergedLines.push(buffer);
            buffer = '';
        }
    }
    if (buffer) mergedLines.push(buffer);
    return mergedLines;
}

function stopRecording(reason = 'user request') {
    recordingState.isRecording = false;
    recordingState.lastError = reason;
    chrome.runtime.sendMessage({ action: 'recordingStopped', reason: reason }).catch(() => { });
    if (recordingState.courseTab) {
        chrome.tabs.sendMessage(recordingState.courseTab, { action: 'stopRecording', reason: reason }).catch(() => { });
    }
    chrome.storage.local.set({ transcriptData: recordingState.transcriptData });
}

function finishRecording() {
    recordingState.isRecording = false;
    chrome.storage.local.set({
        transcriptData: recordingState.transcriptData,
        courseData: recordingState.courseData
    }, () => {
        chrome.runtime.sendMessage({ action: 'recordingComplete' }).catch(() => { });
        if (recordingState.courseTab) {
            chrome.tabs.sendMessage(recordingState.courseTab, { action: 'recordingComplete' }).catch(() => { });
        }
    });
}
