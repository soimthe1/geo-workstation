import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { brand } from '@/brand';

i18n.use(initReactI18next).init({
  lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
  resources: {
    en: { translation: {
      appName: brand.name, tagline: brand.tagline ?? '',
      newWorkspace: 'New Workspace', openWorkspace: 'Open Workspace', save: 'Save', saveAs: 'Save As',
      import: 'Import', export: 'Export', addData: 'Add Data', search: 'Search', coordinates: 'Coordinates',
      bookmarks: 'Bookmarks', drawing: 'Drawing', measurement: 'Measurement', models: '3D Models',
      scenarioStudio: 'Scenario Studio', timeline: 'Timeline', heatmap: 'Heatmap', analysis: 'Analysis', settings: 'Settings',
    } },
    ar: { translation: {
      appName: brand.name_ar || brand.name, tagline: brand.tagline_ar || brand.tagline || '', newWorkspace: 'مساحة عمل جديدة', openWorkspace: 'فتح مساحة العمل',
      save: 'حفظ', saveAs: 'حفظ باسم', import: 'استيراد', export: 'تصدير', addData: 'إضافة بيانات', search: 'بحث',
      coordinates: 'الإحداثيات', bookmarks: 'الإشارات المرجعية', drawing: 'الرسم', measurement: 'القياس', models: 'نماذج ثلاثية الأبعاد',
      scenarioStudio: 'استوديو السيناريو', timeline: 'الخط الزمني', heatmap: 'الخريطة الحرارية', analysis: 'التحليل', settings: 'الإعدادات',
    } },
  },
});

export default i18n;
