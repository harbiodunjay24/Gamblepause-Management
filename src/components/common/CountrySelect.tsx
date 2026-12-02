import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Globe, ChevronDown, Search, Check, X } from 'lucide-react';
import {
  ALL_COUNTRIES,
  OTHER_COUNTRY_OPTION,
  isKnownCountry,
  normalizeCountryInput,
} from '../../data/countries';

export interface CountrySelectProps {
  id?: string;
  label?: string;
  value: string;
  onChange: (countryValue: string, meta?: { isOtherSelected: boolean; rawInput: string }) => void;
  onOtherModeChange?: (isOther: boolean) => void;
  required?: boolean;
  allowClear?: boolean;
  placeholder?: string;
  error?: string;
  disabled?: boolean;
  className?: string;
}

export const CountrySelect: React.FC<CountrySelectProps> = ({
  id = 'country-select',
  label = 'Country',
  value,
  onChange,
  onOtherModeChange,
  required = false,
  allowClear = false,
  placeholder = 'Select a country...',
  error,
  disabled = false,
  className = '',
}) => {
  const initialIsOther = Boolean(
    value && value.trim() && !isKnownCountry(value) && value.trim().toLowerCase() !== 'other'
  );

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isOtherSelected, setIsOtherSelected] = useState(initialIsOther);
  const [manualCountryText, setManualCountryText] = useState(initialIsOther ? value : '');
  const [manualTouched, setManualTouched] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const manualInputRef = useRef<HTMLInputElement>(null);

  // Synchronize external value updates (e.g., reset or record hydration) without hijacking manual typing
  useEffect(() => {
    const trimmed = String(value || '').trim();
    if (!trimmed) {
      if (!isOtherSelected) {
        setManualCountryText('');
      }
      return;
    }
    if (trimmed.toLowerCase() === 'other') {
      setIsOtherSelected(true);
      onOtherModeChange?.(true);
      return;
    }
    if (isKnownCountry(trimmed)) {
      if (isOtherSelected) {
        setIsOtherSelected(false);
        onOtherModeChange?.(false);
      }
      setManualCountryText('');
    } else {
      setIsOtherSelected(true);
      onOtherModeChange?.(true);
      if (manualCountryText.trim() !== trimmed) {
        setManualCountryText(value);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return ALL_COUNTRIES;
    return ALL_COUNTRIES.filter((c) => c.toLowerCase().includes(q));
  }, [searchQuery]);

  // Outside click & touch dismiss (desktop + mobile)
  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setHighlightedIndex(0);
      const timer = setTimeout(() => {
        searchInputRef.current?.focus();
      }, 20);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  const handleSelectStandardCountry = (country: string) => {
    setIsOtherSelected(false);
    setManualCountryText('');
    setManualTouched(false);
    setSearchQuery('');
    setIsOpen(false);
    onOtherModeChange?.(false);
    onChange(country, { isOtherSelected: false, rawInput: country });
  };

  const handleSelectOther = () => {
    setIsOtherSelected(true);
    setSearchQuery('');
    setIsOpen(false);
    setManualTouched(false);
    onOtherModeChange?.(true);
    const cleanedExisting = normalizeCountryInput(manualCountryText);
    onChange(cleanedExisting, { isOtherSelected: true, rawInput: manualCountryText });
    setTimeout(() => {
      manualInputRef.current?.focus();
    }, 30);
  };

  const handleManualInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setManualCountryText(raw);
    const normalized = normalizeCountryInput(raw);
    onChange(normalized, { isOtherSelected: true, rawInput: raw });
  };

  const handleManualBlur = () => {
    setManualTouched(true);
    const normalized = normalizeCountryInput(manualCountryText);
    if (normalized) {
      setManualCountryText(normalized);
      onChange(normalized, { isOtherSelected: true, rawInput: normalized });
    } else if (manualCountryText.trim()) {
      // User typed literal "Other" or only whitespace — clear emitted value
      onChange('', { isOtherSelected: true, rawInput: manualCountryText });
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsOtherSelected(false);
    setManualCountryText('');
    setManualTouched(false);
    setSearchQuery('');
    onOtherModeChange?.(false);
    onChange('', { isOtherSelected: false, rawInput: '' });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (!disabled) setIsOpen(true);
      }
      return;
    }

    const totalItems = filteredCountries.length + 1; // +1 for pinned "Other" at bottom
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % totalItems);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + totalItems) % totalItems);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex < filteredCountries.length) {
        handleSelectStandardCountry(filteredCountries[highlightedIndex]);
      } else {
        handleSelectOther();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
    }
  };

  const manualTrimmed = manualCountryText.replace(/\s+/g, ' ').trim();
  const manualLiteralOther = manualTrimmed.toLowerCase() === 'other';
  const manualInlineError =
    isOtherSelected && manualTouched && !manualTrimmed
      ? 'Please enter your country name.'
      : isOtherSelected && manualLiteralOther
      ? 'Please enter your actual country name instead of "Other".'
      : null;

  const displayTriggerLabel = isOtherSelected
    ? manualTrimmed
      ? `${OTHER_COUNTRY_OPTION} (${manualTrimmed})`
      : OTHER_COUNTRY_OPTION
    : value || '';

  return (
    <div ref={containerRef} className={`relative space-y-2 ${className}`}>
      {label && (
        <label htmlFor={id} className="block text-xs font-semibold text-gray-800">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
      )}

      <div className="relative">
        <button
          id={id}
          type="button"
          disabled={disabled}
          onClick={() => !disabled && setIsOpen((prev) => !prev)}
          onKeyDown={handleKeyDown}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-left text-sm transition-all focus:outline-none focus:ring-2 focus:ring-red-500 ${
            disabled
              ? 'bg-gray-100 text-gray-500 border-gray-200 cursor-not-allowed'
              : error
              ? 'border-red-500 bg-red-50/30 text-gray-900 cursor-pointer'
              : 'border-gray-200 bg-gray-50/50 hover:bg-white focus:bg-white text-gray-900 cursor-pointer'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0 flex-1">
            <Globe className="w-4 h-4 text-gray-400 shrink-0" />
            <span className={`truncate ${displayTriggerLabel ? 'text-gray-900 font-medium' : 'text-gray-400'}`}>
              {displayTriggerLabel || placeholder}
            </span>
          </span>

          <span className="flex items-center gap-1 shrink-0">
            {allowClear && (displayTriggerLabel || isOtherSelected) && !disabled && (
              <span
                role="button"
                tabIndex={-1}
                onClick={handleClear}
                title="Clear country selection"
                className="p-0.5 rounded-full text-gray-400 hover:text-gray-700 hover:bg-gray-200"
              >
                <X className="w-3.5 h-3.5" />
              </span>
            )}
            <ChevronDown
              className={`w-4 h-4 text-gray-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
            />
          </span>
        </button>

        {isOpen && (
          <div
            role="listbox"
            aria-label={label}
            className="absolute left-0 right-0 mt-1.5 z-50 bg-white rounded-xl border border-gray-200 shadow-xl overflow-hidden"
          >
            {/* Sticky Search Bar */}
            <div className="p-2 border-b border-gray-100 bg-gray-50/80">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setHighlightedIndex(0);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder="Search country..."
                  aria-label="Search countries"
                  className="w-full pl-8 pr-7 py-2 text-xs rounded-lg border border-gray-200 bg-white text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 p-0.5"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Scrollable Country List */}
            <div className="max-h-52 overflow-y-auto overscroll-contain divide-y divide-gray-50">
              {filteredCountries.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-gray-500 text-center">
                  No matching country in list — select <strong>Other</strong> below to enter manually.
                </div>
              ) : (
                filteredCountries.map((country, idx) => {
                  const isSelected = !isOtherSelected && value.toLowerCase() === country.toLowerCase();
                  const isHighlighted = highlightedIndex === idx;
                  return (
                    <button
                      key={country}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => handleSelectStandardCountry(country)}
                      className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-red-50 text-red-800 font-bold'
                          : isHighlighted
                          ? 'bg-gray-100 text-gray-900 font-medium'
                          : 'text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <span className="truncate">{country}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-red-600 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>

            {/* Pinned "Other" Option Always at the Bottom of the List */}
            <div className="border-t border-gray-200 bg-gray-50/70">
              <button
                type="button"
                role="option"
                aria-selected={isOtherSelected}
                onClick={handleSelectOther}
                className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  isOtherSelected
                    ? 'bg-red-50 text-red-800 font-bold'
                    : highlightedIndex === filteredCountries.length
                    ? 'bg-gray-200/70 text-gray-900 font-semibold'
                    : 'text-gray-800 font-semibold hover:bg-gray-100'
                }`}
              >
                <span>{OTHER_COUNTRY_OPTION} (Enter manually)</span>
                {isOtherSelected && <Check className="w-3.5 h-3.5 text-red-600 shrink-0" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Required "Enter Country" text field when "Other" is selected */}
      {isOtherSelected && (
        <div className="pt-1">
          <label
            htmlFor={`${id}-manual`}
            className="block text-xs font-semibold text-gray-800 mb-1"
          >
            Enter Country <span className="text-red-500">*</span>
          </label>
          <input
            ref={manualInputRef}
            id={`${id}-manual`}
            type="text"
            required
            disabled={disabled}
            placeholder="Type your country name"
            value={manualCountryText}
            onChange={handleManualInputChange}
            onBlur={handleManualBlur}
            className={`w-full px-3.5 py-2.5 rounded-xl border text-sm transition-all focus:outline-none focus:ring-2 focus:ring-red-500 ${
              error || manualInlineError
                ? 'border-red-500 bg-red-50/30 text-gray-900'
                : 'border-gray-300 bg-white text-gray-900'
            }`}
          />
          {manualInlineError && !error && (
            <p className="text-[11px] text-red-600 mt-1">{manualInlineError}</p>
          )}
        </div>
      )}

      {error && <p className="text-[11px] text-red-600 mt-1">{error}</p>}
    </div>
  );
};
