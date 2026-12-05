// Minimal i18n layer: add a new locale by adding a dictionary below.
export type Locale = "ru" | "en";

const dict = {
  ru: {
    "nav.dashboard": "Дашборд",
    "nav.new": "Новый проект",
    "nav.videos": "Мои видео",
    "nav.clips": "Мои клипы",
    "nav.queue": "Очередь обработки",
    "nav.settings": "Настройки",
    "status.draft": "Черновик",
    "status.queued": "В очереди",
    "status.processing": "Обработка",
    "status.running": "Выполняется",
    "status.completed": "Готово",
    "status.done": "Готово",
    "status.failed": "Ошибка",
    "status.canceled": "Отменено",
    "status.pending": "Ожидает",
    "status.rendering": "Рендеринг",
    "status.ready": "Готов",
    "status.skipped": "Пропущено",
    "stage.fetch": "Получение видео",
    "stage.audio": "Извлечение аудио",
    "stage.speech": "Распознавание речи",
    "stage.visual": "Анализ визуального содержимого",
    "stage.chat": "Анализ активности чата",
    "stage.detect": "Поиск интересных событий",
    "stage.score": "Оценка найденных моментов",
    "stage.clips": "Создание клипов",
    "stage.subtitles": "Обработка субтитров",
    "stage.render": "Финальный рендеринг",
    "mode.all": "Все категории",
    "mode.funny": "Максимально смешные",
    "mode.interesting": "Самые интересные",
    "mode.emotional": "Эмоциональные реакции",
    "mode.unexpected": "Неожиданные события",
    "mode.meme": "Мемные моменты",
    "mode.best": "Лучшие моменты стрима",
    "sens.strict": "Строгий — только сильные моменты",
    "sens.balanced": "Сбалансированный",
    "sens.max": "Максимальный — больше моментов",
  },
  en: {},
} as const;

export function t(key: string, locale: Locale = "ru"): string {
  const d = dict[locale] as Record<string, string>;
  return d[key] ?? (dict.ru as Record<string, string>)[key] ?? key;
}

export const STAGES = ["fetch", "audio", "speech", "visual", "chat", "detect", "score", "clips", "subtitles", "render"] as const;
export type StageKey = (typeof STAGES)[number];
