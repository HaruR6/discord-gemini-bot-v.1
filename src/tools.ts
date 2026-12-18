import { Type, type FunctionDeclaration } from '@google/genai';

/**
 * Gemini の Function Calling に渡す無料リアルタイム情報取得ツール定義。
 */
export const chatToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'get_current_time',
    description:
      '現在の日本時間（JST）の日付・曜日・時刻を取得します。「今日何日？」「今何時？」や最新情報を調べる基準日が必要なときに使います。',
  },
  {
    name: 'get_weather',
    description:
      '指定した都市の現在の天気・気温・湿度・風速と今日〜明日の天気予報を取得します（Open-Meteo API）。',
    parameters: {
      type: Type.OBJECT,
      properties: {
        city: {
          type: Type.STRING,
          description:
            '都市名（必ず英語で指定してください。例: Tokyo, Osaka, Sapporo, Nagoya, Fukuoka, Naha, New York）',
        },
      },
      required: ['city'],
    },
  },
  {
    name: 'search_news',
    description:
      'Google ニュース（日本語）から最新のニュース記事を検索・取得します。最新ニュース、時事問題、最近の出来事、スポーツ・エンタメ・ITの最新情報などを調べるときに使います。',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            '検索キーワード。省略または空文字の場合は日本のトップニュースを取得します。',
        },
        limit: {
          type: Type.INTEGER,
          description: '取得する記事件数（デフォルト: 6、最大: 10）',
        },
      },
    },
  },
  {
    name: 'search_wikipedia',
    description:
      '日本語 Wikipedia から人物・用語・作品・出来事などの概要を検索して取得します。',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: '検索したいキーワードや名称',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'fetch_webpage',
    description:
      '指定された公開 Web ページ（http/https）の本文テキストを取得します。ユーザーが共有した URL の内容を読んで要約・解説するときに使います。',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: '取得する Web ページの URL（http:// または https://）',
        },
      },
      required: ['url'],
    },
  },
];

const WEATHER_CODE_JA: Record<number, string> = {
  0: '快晴',
  1: 'おおむね晴れ',
  2: '一部曇り',
  3: '曇り',
  45: '霧',
  48: '霧氷',
  51: '弱い霧雨',
  53: '霧雨',
  55: '強い霧雨',
  61: '弱い雨',
  63: '雨',
  65: '強い雨',
  71: '弱い雪',
  73: '雪',
  75: '強い雪',
  77: 'あられ',
  80: '弱いにわか雨',
  81: 'にわか雨',
  82: '激しいにわか雨',
  85: '弱いにわか雪',
  86: '強いにわか雪',
  95: '雷雨',
  96: 'ひょうを伴う雷雨',
  99: '激しいひょうを伴う雷雨',
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function getCurrentTime(): Record<string, unknown> {
  const now = new Date();
  const formatted = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);

  return {
    timezone: 'Asia/Tokyo (JST)',
    formatted,
    iso: now.toISOString(),
  };
}

const JA_CITY_MAP: Record<string, string> = {
  東京: 'Tokyo',
  東京都: 'Tokyo',
  横浜: 'Yokohama',
  大阪: 'Osaka',
  大阪府: 'Osaka',
  京都: 'Kyoto',
  神戸: 'Kobe',
  名古屋: 'Nagoya',
  札幌: 'Sapporo',
  仙台: 'Sendai',
  広島: 'Hiroshima',
  福岡: 'Fukuoka',
  那覇: 'Naha',
  沖縄: 'Naha',
  金沢: 'Kanazawa',
  新潟: 'Niigata',
  静岡: 'Shizuoka',
  岡山: 'Okayama',
  熊本: 'Kumamoto',
  鹿児島: 'Kagoshima',
  千葉: 'Chiba',
  さいたま: 'Saitama',
};

async function getWeather(city: string): Promise<Record<string, unknown>> {
  const normalizedCity = JA_CITY_MAP[city.trim()] ?? city.trim();
  const geoUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
  geoUrl.searchParams.set('name', normalizedCity);
  geoUrl.searchParams.set('count', '1');
  geoUrl.searchParams.set('language', 'ja');
  geoUrl.searchParams.set('format', 'json');

  const geoRes = await fetch(geoUrl, { signal: AbortSignal.timeout(8000) });
  if (!geoRes.ok) {
    return { error: `位置情報の取得に失敗しました (HTTP ${geoRes.status})` };
  }
  const geoData = (await geoRes.json()) as {
    results?: Array<{
      name: string;
      country?: string;
      admin1?: string;
      latitude: number;
      longitude: number;
      timezone?: string;
    }>;
  };

  const place = geoData.results?.[0];
  if (!place) {
    return { error: `「${city}」の位置情報が見つかりませんでした。` };
  }

  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.searchParams.set('latitude', String(place.latitude));
  weatherUrl.searchParams.set('longitude', String(place.longitude));
  weatherUrl.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
  );
  weatherUrl.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  );
  weatherUrl.searchParams.set('forecast_days', '3');
  weatherUrl.searchParams.set('timezone', place.timezone || 'Asia/Tokyo');

  const weatherRes = await fetch(weatherUrl, {
    signal: AbortSignal.timeout(8000),
  });
  if (!weatherRes.ok) {
    return { error: `天気データの取得に失敗しました (HTTP ${weatherRes.status})` };
  }

  const data = (await weatherRes.json()) as {
    current?: {
      time: string;
      temperature_2m: number;
      apparent_temperature: number;
      relative_humidity_2m: number;
      weather_code: number;
      wind_speed_10m: number;
    };
    daily?: {
      time: string[];
      weather_code: number[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_probability_max: number[];
    };
  };

  const current = data.current;
  const daily = data.daily;

  return {
    location: [place.country, place.admin1, place.name]
      .filter(Boolean)
      .join(' '),
    current: current
      ? {
          time: current.time,
          weather: WEATHER_CODE_JA[current.weather_code] ?? `コード:${current.weather_code}`,
          temperatureC: current.temperature_2m,
          apparentTemperatureC: current.apparent_temperature,
          humidityPercent: current.relative_humidity_2m,
          windSpeedKmh: current.wind_speed_10m,
        }
      : null,
    forecast: daily
      ? daily.time.map((date, i) => ({
          date,
          weather:
            WEATHER_CODE_JA[daily.weather_code[i]] ??
            `コード:${daily.weather_code[i]}`,
          maxTempC: daily.temperature_2m_max[i],
          minTempC: daily.temperature_2m_min[i],
          precipitationProbabilityPercent:
            daily.precipitation_probability_max[i],
        }))
      : [],
  };
}

async function searchNews(
  query?: string,
  limit = 6,
): Promise<Record<string, unknown>> {
  const maxItems = Math.min(Math.max(limit || 6, 1), 10);
  const trimmed = query?.trim();
  const rssUrl = trimmed
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(trimmed)}&hl=ja&gl=JP&ceid=JP:ja`
    : 'https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja';

  const res = await fetch(rssUrl, {
    headers: { 'User-Agent': 'DiscordGeminiBot/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    return { error: `ニュースの取得に失敗しました (HTTP ${res.status})` };
  }

  const xml = await res.text();
  const items: Array<{
    title: string;
    pubDate: string;
    source?: string;
    link: string;
  }> = [];

  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const titleMatch = /<title>([\s\S]*?)<\/title>/.exec(block);
    const linkMatch = /<link>([\s\S]*?)<\/link>/.exec(block);
    const pubDateMatch = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(block);
    const sourceMatch = /<source[^>]*>([\s\S]*?)<\/source>/.exec(block);

    if (titleMatch && linkMatch) {
      items.push({
        title: decodeXmlEntities(titleMatch[1]),
        pubDate: pubDateMatch ? decodeXmlEntities(pubDateMatch[1]) : '',
        source: sourceMatch ? decodeXmlEntities(sourceMatch[1]) : undefined,
        link: decodeXmlEntities(linkMatch[1]),
      });
    }
  }

  return {
    query: trimmed || '日本のトップニュース',
    count: items.length,
    articles: items,
  };
}

async function searchWikipedia(
  query: string,
): Promise<Record<string, unknown>> {
  const searchUrl = new URL('https://ja.wikipedia.org/w/api.php');
  searchUrl.searchParams.set('action', 'query');
  searchUrl.searchParams.set('list', 'search');
  searchUrl.searchParams.set('srsearch', query);
  searchUrl.searchParams.set('srlimit', '3');
  searchUrl.searchParams.set('format', 'json');

  const searchRes = await fetch(searchUrl, {
    headers: { 'User-Agent': 'DiscordGeminiBot/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!searchRes.ok) {
    return { error: `Wikipedia 検索に失敗しました (HTTP ${searchRes.status})` };
  }

  const searchData = (await searchRes.json()) as {
    query?: { search?: Array<{ title: string; snippet: string }> };
  };
  const topHit = searchData.query?.search?.[0];
  if (!topHit) {
    return { query, message: '該当する記事が見つかりませんでした。' };
  }

  const summaryUrl = `https://ja.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topHit.title)}`;
  const summaryRes = await fetch(summaryUrl, {
    headers: { 'User-Agent': 'DiscordGeminiBot/1.0' },
    signal: AbortSignal.timeout(8000),
  });

  if (!summaryRes.ok) {
    return {
      title: topHit.title,
      snippet: topHit.snippet.replace(/<[^>]+>/g, ''),
    };
  }

  const summary = (await summaryRes.json()) as {
    title?: string;
    description?: string;
    extract?: string;
    content_urls?: { desktop?: { page?: string } };
  };

  return {
    title: summary.title || topHit.title,
    description: summary.description,
    extract: summary.extract,
    url: summary.content_urls?.desktop?.page,
  };
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.') ||
    lower.startsWith('169.254.')
  ) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(lower)) {
    return true;
  }
  return false;
}

async function fetchWebpage(rawUrl: string): Promise<Record<string, unknown>> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { error: '無効な URL です。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'http または https の URL のみ取得できます。' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { error: 'ローカル・プライベートアドレスにはアクセスできません。' };
  }

  const res = await fetch(parsed, {
    headers: { 'User-Agent': 'DiscordGeminiBot/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    return { error: `ページの取得に失敗しました (HTTP ${res.status})` };
  }

  const html = await res.text();
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : undefined;

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    url: parsed.toString(),
    title,
    content: text.slice(0, 4000),
    truncated: text.length > 4000,
  };
}

export async function executeChatTool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  try {
    switch (name) {
      case 'get_current_time':
        return getCurrentTime();
      case 'get_weather':
        return await getWeather(String(args.city ?? '東京'));
      case 'search_news':
        return await searchNews(
          typeof args.query === 'string' ? args.query : undefined,
          typeof args.limit === 'number' ? args.limit : 6,
        );
      case 'search_wikipedia':
        return await searchWikipedia(String(args.query ?? ''));
      case 'fetch_webpage':
        return await fetchWebpage(String(args.url ?? ''));
      default:
        return { error: `未対応のツールです: ${name}` };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: `ツール実行エラー: ${message}` };
  }
}
