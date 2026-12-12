const SCOREKEEPER_LANGUAGES = {
  en: "English", vi: "Tiếng Việt", zh: "简体中文", ja: "日本語", ko: "한국어",
  th: "ไทย", id: "Bahasa Indonesia", ru: "Русский", es: "Español"
};

const scorekeeperStrings = {
  vi: ["Kết nối", "Ngắt kết nối", "Bảng điểm", "Quà tặng", "Cài đặt", "Công cụ trực tiếp", "Mẫu phòng", "Bắt đầu vòng", "Kết thúc vòng", "Vòng", "Giây", "Điểm chương trình", "Chế độ", "Tiện ích", "Báo cáo", "Chia sẻ", "Ngôn ngữ", "Xong", "Lưu", "Áp dụng", "Xem trước", "Sao chép liên kết", "Bắt đầu", "Tạm dừng", "Đặt lại"],
  zh: ["连接", "断开连接", "计分板", "礼物记录", "设置", "直播工具", "直播间预设", "开始回合", "结束回合", "回合", "秒", "整场分数", "玩法", "组件", "报表", "共享", "语言", "完成", "保存", "应用", "预览", "复制链接", "开始", "暂停", "重置"],
  ja: ["接続", "切断", "スコアボード", "ギフト履歴", "設定", "ライブツール", "ルームプリセット", "ラウンド開始", "ラウンド終了", "ラウンド", "秒", "全体スコア", "配信形式", "ウィジェット", "レポート", "共有", "言語", "完了", "保存", "適用", "プレビュー", "リンクをコピー", "開始", "一時停止", "リセット"],
  ko: ["연결", "연결 해제", "점수판", "선물 기록", "설정", "라이브 도구", "방 프리셋", "라운드 시작", "라운드 종료", "라운드", "초", "전체 점수", "방송 형식", "위젯", "보고서", "공유", "언어", "완료", "저장", "적용", "미리보기", "링크 복사", "시작", "일시 중지", "초기화"],
  th: ["เชื่อมต่อ", "ยกเลิกการเชื่อมต่อ", "กระดานคะแนน", "รายการของขวัญ", "การตั้งค่า", "เครื่องมือไลฟ์", "พรีเซ็ตห้อง", "เริ่มรอบ", "จบรอบ", "รอบ", "วินาที", "คะแนนรวม", "รูปแบบไลฟ์", "วิดเจ็ต", "รายงาน", "แชร์", "ภาษา", "เสร็จสิ้น", "บันทึก", "นำไปใช้", "ดูตัวอย่าง", "คัดลอกลิงก์", "เริ่ม", "หยุดชั่วคราว", "รีเซ็ต"],
  id: ["Hubungkan", "Putuskan", "Papan skor", "Catatan hadiah", "Pengaturan", "Alat siaran", "Preset ruang", "Mulai ronde", "Akhiri ronde", "Ronde", "Detik", "Skor acara", "Format siaran", "Widget", "Laporan", "Berbagi", "Bahasa", "Selesai", "Simpan", "Terapkan", "Pratinjau", "Salin tautan", "Mulai", "Jeda", "Reset"],
  ru: ["Подключить", "Отключить", "Табло", "Подарки", "Настройки", "Инструменты эфира", "Шаблоны комнат", "Начать раунд", "Завершить раунд", "Раунд", "Секунды", "Общий счёт", "Формат эфира", "Виджеты", "Отчёты", "Доступ", "Язык", "Готово", "Сохранить", "Применить", "Просмотр", "Копировать ссылку", "Начать", "Пауза", "Сбросить"],
  es: ["Conectar", "Desconectar", "Marcador", "Registro de regalos", "Configuración", "Herramientas en vivo", "Ajustes de sala", "Iniciar ronda", "Finalizar ronda", "Ronda", "Segundos", "Puntuación total", "Formato del show", "Widgets", "Informes", "Compartir", "Idioma", "Listo", "Guardar", "Aplicar", "Vista previa", "Copiar enlace", "Iniciar", "Pausar", "Restablecer"]
};
const englishLabels = ["Connect", "Disconnect", "Scoreboard", "Gift events", "Settings", "Live tools", "Room presets", "Start round", "End round", "Round", "Seconds", "Show scores", "Show format", "Widgets", "Reports", "Sharing", "Language", "Done", "Save", "Apply", "Preview", "Copy link", "Start", "Pause", "Reset"];
let scorekeeperLanguage = localStorage.getItem("scorekeeper-language") || "en";

function tr(value) {
  return scorekeeperStrings[scorekeeperLanguage]?.[englishLabels.indexOf(value)] || value;
}

function applyScorekeeperLanguage(language = scorekeeperLanguage) {
  scorekeeperLanguage = Object.hasOwn(SCOREKEEPER_LANGUAGES, language) ? language : "en";
  localStorage.setItem("scorekeeper-language", scorekeeperLanguage);
  document.documentElement.lang = scorekeeperLanguage;
  const selector = {
    ".scoreboard-panel h2": "Scoreboard", ".event-panel h2": "Gift events", "#settings span": "Settings",
    "#open-studio, #studio-title": "Live tools", "#room-presets, #preset-title": "Room presets", "#start-round": "Start round",
    "#end-round": "End round", "label[for=round-seconds]": "Seconds", "#studio-tab-format": "Show format",
    "#studio-tab-widgets": "Widgets", "#studio-tab-reports": "Reports", "#studio-tab-sharing": "Sharing",
    "#studio-tab-language": "Language", "#studio-done, #preset-close": "Done"
  };
  for (const [key, text] of Object.entries(selector)) for (const element of document.querySelectorAll(key)) element.textContent = tr(text);
}

applyScorekeeperLanguage();
