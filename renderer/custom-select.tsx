import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronDown, Check } from './icons';

export interface SelectOption {
  label: string;
  value: string | number;
  disabled?: boolean;
}

interface CustomSelectProps {
  options: SelectOption[];
  value: string | number;
  onChange: (val: any) => void;
  className?: string;
  triggerClassName?: string;
  style?: React.CSSProperties;
  floating?: boolean;
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  options,
  value,
  onChange,
  className = '',
  triggerClassName,
  style,
  floating = false
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find(o => String(o.value) === String(value)) || options[0];

  useEffect(() => {
    if (isOpen) {
      const handleClickOutside = (e: MouseEvent) => {
        if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
          setIsOpen(false);
        }
      };
      const handleEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setIsOpen(false);
      };
      
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleEscape);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleEscape);
      };
    }
  }, [isOpen]);

  const defaultTrigger = 'bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2.5 text-sm text-white/80 transition-colors hover:bg-white/[0.06] flex items-center justify-between';
  const finalTrigger = triggerClassName ?? defaultTrigger;

  return (
    <div className={`relative ${floating ? 'w-auto flex-shrink-0' : 'w-full'} ${className}`} style={style} ref={containerRef}>
      <div
        className={`${finalTrigger} cursor-pointer`}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="truncate">{selectedOption?.label}</span>
        <motion.div
          animate={{ rotate: isOpen ? 180 : 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="flex items-center"
        >
          <ChevronDown className="h-3.5 w-3.5 opacity-40" />
        </motion.div>
      </div>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={floating ? { opacity: 0, y: -4, scale: 0.97 } : { height: 0, opacity: 0 }}
            animate={floating ? { opacity: 1, y: 0, scale: 1 } : { height: 'auto', opacity: 1 }}
            exit={floating ? { opacity: 0, y: -4, scale: 0.97 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
            className={floating ? 'absolute right-0 top-full mt-1.5 z-[60] min-w-[136px]' : 'overflow-hidden w-full'}
          >
            <div className={`custom-select-dropdown ${floating ? 'floating' : 'mt-1.5 mb-2'} w-full`}>
              {options.map((option) => (
                <div
                  key={String(option.value)}
                  className={`custom-select-item${option.disabled ? ' disabled' : ''}${String(option.value) === String(value) ? ' active' : ''}`}
                  onClick={() => {
                    if (!option.disabled) {
                      onChange(option.value);
                      setIsOpen(false);
                    }
                  }}
                >
                  <span className="truncate">{option.label}</span>
                  {String(option.value) === String(value) && (
                    <Check className="custom-select-check" />
                  )}
                </div>
              ))}
              <div style={{ minHeight: 5, flexShrink: 0 }} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
