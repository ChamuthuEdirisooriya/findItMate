import { useState } from 'react';
import { Lock, Eye, EyeOff, CheckCircle } from 'lucide-react';
import { authAPI } from '../services/api';

interface ResetPasswordPageProps {
  onNavigate: (page: string) => void;
}

export function ResetPasswordPage({ onNavigate }: ResetPasswordPageProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const token = window.location.pathname.split('/reset-password/')[1];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 6) {
      setError('Password must be at least 6 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setIsLoading(true);
    try {
      const response = await authAPI.resetPassword(token, password);
      if (response.success) {
        setSuccess(true);
      } else {
        setError(response.message || 'Failed to reset password');
      }
    } catch {
      setError('Invalid or expired reset link. Please request a new one.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F0E8] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl p-8">
        <div className="text-center mb-6">
          <div className="w-16 h-16 bg-[#EFEBE9] rounded-2xl flex items-center justify-center mx-auto mb-4">
            {success ? (
              <CheckCircle className="h-8 w-8 text-green-600" />
            ) : (
              <Lock className="h-8 w-8 text-[#3E2723]" />
            )}
          </div>
          <h1 className="text-2xl font-bold text-[#3E2723]">
            {success ? 'Password Reset!' : 'Set New Password'}
          </h1>
        </div>

        {success ? (
          <div className="space-y-4">
            <p className="text-[#795548] text-center">
              Your password has been reset successfully. You can now log in with your new password.
            </p>
            <button
              onClick={() => onNavigate('home')}
              className="w-full bg-[#3E2723] text-white py-3 rounded-xl font-medium hover:bg-[#2D1B18] transition-colors">
              Go to Home
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-red-700 text-sm">
                {error}
              </div>
            )}

            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-[#795548]" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="New password"
                className="w-full pl-12 pr-12 py-3 rounded-xl bg-[#FAF9F6] border border-[#E8E0D5] text-[#3E2723] placeholder-[#A1887F] focus:outline-none focus:ring-2 focus:ring-[#795548]"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-[#795548] hover:text-[#3E2723]">
                {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
              </button>
            </div>

            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-[#795548]" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full pl-12 pr-4 py-3 rounded-xl bg-[#FAF9F6] border border-[#E8E0D5] text-[#3E2723] placeholder-[#A1887F] focus:outline-none focus:ring-2 focus:ring-[#795548]"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-[#3E2723] text-white py-3 rounded-xl font-medium hover:bg-[#2D1B18] transition-colors disabled:opacity-50">
              {isLoading ? 'Resetting...' : 'Reset Password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
