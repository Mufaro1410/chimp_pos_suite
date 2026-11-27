/** Printing and sharing a receipt from the phone. */
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

/** expo-print on the web prints the whole page; print just the receipt from a hidden frame instead. */
function printHtmlOnWeb(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

export async function printHtml(html: string) {
  if (Platform.OS === 'web') printHtmlOnWeb(html);
  else await Print.printAsync({ html });
}

/** As a PDF through the phone's share sheet: WhatsApp, email, a Bluetooth printer's app, … */
export async function shareHtml(html: string, title: string) {
  if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) return printHtml(html);
  const { uri } = await Print.printToFileAsync({ html, width: 300 });
  await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: title, UTI: 'com.adobe.pdf' });
}
