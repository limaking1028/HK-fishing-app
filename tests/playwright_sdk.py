"""用 npm 鎖定嘅 Supabase SDK 跑瀏覽器測試，免靠 CDN。"""
from pathlib import Path

SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
SDK_FILE = Path(__file__).resolve().parents[1] / 'node_modules/@supabase/supabase-js/dist/umd/supabase.js'


def with_local_sdk(handler):
    def route(request):
        if request.request.url == SDK_URL:
            return request.fulfill(content_type='application/javascript', path=SDK_FILE)
        return handler(request)
    return route
