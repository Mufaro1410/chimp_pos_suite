/** The ESC/POS encoder lives in @chimppos/core so the phone prints the same bytes to Bluetooth printers. */
import { escpos } from '@chimppos/core';

export const { ascii, columns, drawerPulse, encode, pairLines, wrap } = escpos;
export type PaperWidth = escpos.PaperWidth;
export type EscPosOptions = escpos.EscPosOptions;
