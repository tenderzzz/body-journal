import React from 'react';
import { createRoot } from 'react-dom/client';
import { PhoneJournal } from '../src/mobile/PhoneJournal';
import '../src/ui/appearance.css';
createRoot(document.getElementById('root')!).render(<PhoneJournal />);
