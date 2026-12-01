install:
	npm ci

# A fresh git worktree has no node_modules (it is git-ignored). Install
# dependencies before any mandatory check so a check never fails for a missing
# toolchain or gets skipped as "not applicable".
deps:
	@if [ ! -d node_modules ]; then npm ci; fi

setup: install build

build: deps
	npm run build

dev: deps
	npm run dev

start:
	npm run preview

test: test-sdlc-integration
	npm test

test-sdlc-integration: deps
	npm run test:sdlc

lint: deps
	npm run lint

lint-arch: deps
	npm run lint:arch

lint-fix: deps
	npm run lint:fix

.PHONY: install deps setup build dev start test test-sdlc-integration lint lint-arch lint-fix
