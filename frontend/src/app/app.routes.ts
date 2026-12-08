import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./features/home/home.component').then((m) => m.HomeComponent),
  },
  {
    path: 'schedule',
    loadComponent: () => import('./features/booking/booking.component').then((m) => m.BookingComponent),
  },
  {
    path: 'membership',
    loadComponent: () => import('./features/membership/membership.component').then((m) => m.MembershipComponent),
  },
  {
    path: 'pay',
    loadComponent: () => import('./features/pay/pay.component').then((m) => m.PayComponent),
  },
  { path: '**', redirectTo: '' },
];
