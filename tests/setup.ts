import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { revokeAllObjectUrls } from '../src/adapters/objectUrls';
import { initialWorkflowState, useWorkflowStore } from '../src/store/workflow';

beforeEach(() => {
  useWorkflowStore.setState({ ...initialWorkflowState });
});

afterEach(() => {
  cleanup();
  revokeAllObjectUrls();
});
