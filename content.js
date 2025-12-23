// Content script for Udemy Transcript Extractor
(function () {
  'use strict';

  let progressOverlay = null;

  // Listen for messages from background script
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'getCourseStructure') {
      try {
        const courseInfo = getCourseInfo();
        if (courseInfo.courseId) {
          sendResponse({ success: true, courseId: courseInfo.courseId, courseName: courseInfo.courseName });
        } else {
          sendResponse({ success: false, error: 'Could not find course ID' });
        }
      } catch (error) {
        console.error('Error getting course structure:', error);
        sendResponse({ success: false, error: error.message });
      }
      return true;
    }

    else if (message.action === 'updateProgress') {
      showProgressOverlay(message);
      sendResponse({ success: true });
      return true;
    }

    else if (message.action === 'stopRecording') {
      hideProgressOverlay();
      showNotification(`擷取已停止: ${message.reason}`, 'warning');
      sendResponse({ success: true });
      return true;
    }

    else if (message.action === 'recordingComplete') {
      hideProgressOverlay();
      showNotification('逐字稿擷取完成！請點擊擴充功能下載 ZIP 檔案。', 'success');
      sendResponse({ success: true });
      return true;
    }
  });

  // Extract course information from the page URL
  function getCourseInfo() {
    const url = window.location.href;
    const courseId = extractCourseId(url);
    const courseName = extractCourseName();

    console.log('Extracted course info:', { courseId, courseName });
    return { courseId, courseName };
  }

  // Extract course ID from URL
  function extractCourseId(url) {
    // Try to get from URL path: /course/course-name/learn/lecture/xxx
    const pathMatch = url.match(/\/course\/([^\/]+)/);
    if (pathMatch) {
      // The course "slug" is in the URL, but we need the numeric ID
      // We'll try to get it from the page's data
      const courseIdFromPage = getCourseIdFromPage();
      if (courseIdFromPage) {
        return courseIdFromPage;
      }
    }
    return null;
  }

  // Try to get course ID from page data or meta tags
  function getCourseIdFromPage() {
    let courseId = null;

    // Method 1: Try body attributes (Common in modern Udemy)
    courseId = document.body.getAttribute('data-clp-course-id');
    if (courseId) return courseId;

    // Method 2: Check for UD global object (Script injection required to access window variables typically, 
    // but sometimes we can find it in the DOM structure or script tags)

    // Method 3: Search in script tags text content (Most reliable for protected pages)
    // We look for patterns like "id":123456 inside course structures
    const scripts = document.querySelectorAll('script');
    for (const script of scripts) {
      const content = script.textContent;
      if (!content) continue;

      // Look for UD.course = {...}
      const udMatch = content.match(/UD\.course\s*=\s*\{[^}]*"id"\s*:\s*(\d+)/);
      if (udMatch) return udMatch[1];

      // Look for "courseId" in JSON objects
      // "courseId":123456
      const jsonMatch = content.match(/"courseId"\s*:\s*(\d+)/);
      if (jsonMatch) return jsonMatch[1];

      // Look for "course_id"
      const courseIdMatch = content.match(/["']course_id["']\s*:\s*["']?(\d+)["']?/);
      if (courseIdMatch) return courseIdMatch[1];
    }

    // Method 4: Specific Meta Tags
    const metaId = document.querySelector('meta[name="udemy_course_id"]');
    if (metaId) return metaId.content;

    // Method 5: Twitter/OpenGraph tags
    const twitterMeta = document.querySelector('meta[name="twitter:app:id:googleplay"]');
    if (twitterMeta && twitterMeta.content) {
      const match = twitterMeta.content.match(/course_(\d+)/);
      if (match) return match[1];
    }

    // Method 6: JSON-LD Structured Data
    const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of jsonLdScripts) {
      try {
        const data = JSON.parse(script.textContent);
        // Direct Course type
        if (data['@type'] === 'Course' && data.identifier) return data.identifier;
        if (data['@type'] === 'Product' && data.productID) return data.productID;

        // Inside @graph
        if (data['@graph']) {
          const course = data['@graph'].find(item => item['@type'] === 'Course');
          if (course && course.identifier) return course.identifier;
        }
      } catch (e) { }
    }

    // Method 7: Check Performance Entries (Network Requests) - MOST RELIABLE FOR SPA
    // We look for API calls that naturally happen when loading the course
    try {
      const resources = performance.getEntriesByType("resource");
      for (const resource of resources) {
        // Pattern 1: /api-2.0/courses/12345/
        const match = resource.name.match(/\/api-2\.0\/courses\/(\d+)\//);
        if (match) {
          console.log('Found ID from network logs (courses):', match[1]);
          return match[1];
        }

        // Pattern 2: /api-2.0/users/me/subscribed-courses/12345/
        const match2 = resource.name.match(/\/subscribed-courses\/(\d+)\//);
        if (match2) {
          console.log('Found ID from network logs (subscribed-courses):', match2[1]);
          return match2[1];
        }
      }
    } catch (e) {
      console.error('Error checking performance entries:', e);
    }

    // Method 8: DOM Attributes (Sidebar etc)
    const dataEl = document.querySelector('[data-course-id]');
    if (dataEl) return dataEl.getAttribute('data-course-id');

    // Fail-safe: Try to parse from the URL if it contains the ID directly (rare but possible in some views)
    // e.g. /course/123456/
    const urlIdMatch = window.location.href.match(/\/course\/(\d+)\//);
    if (urlIdMatch) return urlIdMatch[1];

    return null;
  }

  // Extract course name from page
  function extractCourseName() {
    // Try multiple selectors for course title
    const selectors = [
      'h1.udlite-heading-xl',
      'h1.ud-heading-xl',
      'h1.course-title',
      '[data-purpose="course-title"]',
      '.ud-text-heading-lg',
      'title'
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element) {
        let name = element.textContent.trim();
        // Clean up the name if it's from title tag
        if (selector === 'title') {
          name = name.replace(' | Udemy', '').replace(' - Udemy', '').trim();
        }
        if (name) {
          return name;
        }
      }
    }

    // Fallback: Try to get from URL
    const urlMatch = window.location.pathname.match(/\/course\/([^\/]+)/);
    if (urlMatch) {
      return urlMatch[1].replace(/-/g, ' ');
    }

    return 'Udemy Course';
  }

  // Show progress overlay on the page
  function showProgressOverlay(message) {
    if (!progressOverlay) {
      createProgressOverlay();
    }

    const progressText = progressOverlay.querySelector('.utet-progress-text');
    const progressBar = progressOverlay.querySelector('.utet-progress-fill');
    const currentItem = progressOverlay.querySelector('.utet-current-item');

    const percentage = (message.processedCount / message.totalCount) * 100;

    progressText.textContent = `擷取進度: ${message.processedCount} / ${message.totalCount}`;
    progressBar.style.width = `${percentage}%`;
    currentItem.textContent = `📖 ${message.sectionTitle} > ${message.lectureTitle}`;

    progressOverlay.classList.remove('utet-hidden');
  }

  // Create the progress overlay element
  function createProgressOverlay() {
    progressOverlay = document.createElement('div');
    progressOverlay.className = 'utet-overlay utet-hidden';
    progressOverlay.innerHTML = `
      <div class="utet-overlay-content">
        <div class="utet-header">
          <span class="utet-icon">📚</span>
          <span>Udemy 逐字稿擷取中...</span>
        </div>
        <div class="utet-progress-text">擷取進度: 0 / 0</div>
        <div class="utet-progress-bar">
          <div class="utet-progress-fill"></div>
        </div>
        <div class="utet-current-item"></div>
      </div>
    `;

    // Add styles
    const style = document.createElement('style');
    style.textContent = `
      .utet-overlay {
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 999999;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }

      .utet-overlay.utet-hidden {
        display: none;
      }

      .utet-overlay-content {
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
        border-radius: 12px;
        padding: 16px 20px;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
        border: 1px solid rgba(255, 255, 255, 0.1);
        min-width: 300px;
        color: white;
      }

      .utet-header {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 12px;
        font-weight: 600;
      }

      .utet-icon {
        font-size: 1.2em;
      }

      .utet-progress-text {
        font-size: 0.9em;
        color: #a78bfa;
        margin-bottom: 8px;
      }

      .utet-progress-bar {
        height: 6px;
        background: rgba(255, 255, 255, 0.1);
        border-radius: 3px;
        overflow: hidden;
        margin-bottom: 10px;
      }

      .utet-progress-fill {
        height: 100%;
        background: linear-gradient(90deg, #7c3aed 0%, #f472b6 100%);
        border-radius: 3px;
        width: 0%;
        transition: width 0.3s ease;
      }

      .utet-current-item {
        font-size: 0.8em;
        color: #a0aec0;
        background: rgba(0, 0, 0, 0.2);
        padding: 8px 10px;
        border-radius: 6px;
        word-break: break-word;
        max-width: 280px;
      }

      .utet-notification {
        position: fixed;
        top: 20px;
        right: 20px;
        z-index: 999999;
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
        border-radius: 12px;
        padding: 16px 24px;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        display: flex;
        align-items: center;
        gap: 12px;
        animation: utet-slideIn 0.3s ease;
      }

      .utet-notification.success {
        border-left: 4px solid #10b981;
      }

      .utet-notification.warning {
        border-left: 4px solid #f59e0b;
      }

      .utet-notification.error {
        border-left: 4px solid #ef4444;
      }

      @keyframes utet-slideIn {
        from {
          opacity: 0;
          transform: translateX(20px);
        }
        to {
          opacity: 1;
          transform: translateX(0);
        }
      }

      @keyframes utet-fadeOut {
        from {
          opacity: 1;
        }
        to {
          opacity: 0;
        }
      }
    `;

    document.head.appendChild(style);
    document.body.appendChild(progressOverlay);
  }

  // Hide the progress overlay
  function hideProgressOverlay() {
    if (progressOverlay) {
      progressOverlay.classList.add('utet-hidden');
    }
  }

  // Show notification
  function showNotification(message, type = 'info') {
    const notification = document.createElement('div');
    notification.className = `utet-notification ${type}`;

    const icons = {
      success: '✅',
      warning: '⚠️',
      error: '❌',
      info: 'ℹ️'
    };

    notification.innerHTML = `
      <span>${icons[type] || icons.info}</span>
      <span>${message}</span>
    `;

    document.body.appendChild(notification);

    // Remove after 5 seconds
    setTimeout(() => {
      notification.style.animation = 'utet-fadeOut 0.3s ease forwards';
      setTimeout(() => {
        notification.remove();
      }, 300);
    }, 5000);
  }

  console.log('Udemy Transcript Extractor content script loaded');
})();
