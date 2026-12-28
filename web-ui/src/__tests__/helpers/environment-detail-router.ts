import { createRouter } from '@solidjs/router';
import AdministrationLayout from '../../components/admin/AdministrationLayout';
import { EnvironmentAreaDetail } from '../../components/admin/EnvironmentIndex';

export const EnvironmentDetailRouter = createRouter({
  scrollRestoration: false,
  routes: [{
    path: '/admin', component: AdministrationLayout,
    children: [{ path: '/environment/:section', component: EnvironmentAreaDetail }],
  }],
});
